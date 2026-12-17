/**
 * Decision 063 follow-up: output guard scan freshness when staging and collection are paced.
 * Derived from `docs/evidence/guard-freshness-7e3f0534/harness/guard-freshness.ts`; the load now
 * issues each open, read and write through the agent's own `ioPacer` (closes unpaced, as in the
 * agent) in `paced` mode, or directly in `unpaced` mode (the earlier measurement).
 * Run from the repository root:
 * `node --import tsx docs/evidence/guard-pacing-921eedb0/harness/guard-pacing.ts <out.json> [seconds] [paced|unpaced] [8,16,32,64]`.
 * Everything is synthetic: a temporary staging root, synthetic offers, no Docker daemon (a fake
 * read-only inspection answers `verifyInstallation`) and the real guard (`createOutputGuard`) with
 * the real bounded scanner and its default timing (interval 250 ms, TTL 2 s, two scans at a time).
 */
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, open, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { cpus, platform, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { verifyInstallation } from '../../../../agent/src/staging/index.js';
import { createOutputGuard } from '../../../../agent/src/guard/index.js';
import { IoPacer, ioPacer } from '../../../../agent/src/io-pacing/index.js';
import type { OutputWatch } from '../../../../agent/src/guard/index.js';
import { prepareRuntime, runtimeName } from '../../../../agent/src/backends/docker/index.js';
import type { DockerReply, DockerRequest, DockerTransport } from '../../../../agent/src/backends/docker/index.js';

const MiB = 1_048_576;
const fixture = (name: string) => JSON.parse(readFileSync(`contracts/fixtures/valid/${name}.json`, 'utf8'));
const percentile = (values: number[], p: number) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]! * 10) / 10;
};
const summary = (values: number[]) => ({
  samples: values.length, p50Ms: percentile(values, 50), p99Ms: percentile(values, 99), maxMs: percentile(values, 100),
});

class Inspection implements DockerTransport {
  constructor(private readonly config: Record<string, string>) {}
  async request(request: DockerRequest): Promise<DockerReply> {
    const { config } = this;
    const agent = { Id: 'b'.repeat(64), Name: `/${config.agentContainer}`, Image: config.agentImageId,
      Config: { User: config.user }, State: { Running: true, Paused: false, Restarting: false, Dead: false },
      Mounts: [{ Type: 'bind', Source: config.stagingRoot, Destination: config.stagingRoot, RW: true, Propagation: 'rprivate' }] };
    return { ok: true, status: 200, body: request.path.endsWith('/info') ? { ID: config.expectedDaemonId, OSType: 'linux' } : agent };
  }
}
/** A full 256-entry output tree: the directory, 15 subdirectories and 240 one-byte files (one fewer when growing). */
async function tree(directory: string, growing: boolean): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (let d = 0; d < 15; d++) {
    const sub = join(directory, `d${d}`);
    await mkdir(sub, { mode: 0o700 });
    const files = growing && d === 14 ? 15 : 16;
    for (let f = 0; f < files; f++) await writeFile(join(sub, `f${f}`), 'x', { mode: 0o600 });
  }
}
async function allocated(directory: string): Promise<number> {
  let total = (await stat(directory)).blocks * 512;
  for (let d = 0; d < 15; d++) {
    const sub = join(directory, `d${d}`);
    total += (await stat(sub)).blocks * 512;
    for (let f = 0; f < 16; f++) total += await stat(join(sub, `f${f}`)).then((s) => Math.max(s.size, s.blocks * 512), () => 0);
  }
  return total;
}
/** `paced`: every open, read and write takes a permit of the agent's pacer, as staging and collection do. */
let paced = true;
/** The agent's own pacer; `PACED_TASKS` (an exploration only) swaps in another limit. */
const pacer = process.env.PACED_TASKS ? new IoPacer(Number(process.env.PACED_TASKS)) : ioPacer;
const io = <T>(issue: () => Promise<T>): Promise<T> => (paced ? pacer.run(issue) : issue());
/** Staging copies and collection reads: every 1 MiB read or write is one thread-pool task. */
function contention(root: string, copies: number, readers: number) {
  let running = true;
  let bytes = 0;
  const source = join(root, 'load-source');
  const loop = async (index: number, copy: boolean) => {
    const buffer = Buffer.alloc(MiB);
    while (running) {
      const input = await io(() => open(source, 'r'));
      const output = copy ? await io(() => open(join(root, `load-copy-${index}`), 'w', 0o600)) : undefined;
      try {
        for (let offset = 0; running && offset < 64 * MiB; offset += MiB) {
          const at = copy ? offset : Math.floor(Math.random() * 64) * MiB;
          const { bytesRead } = await io(() => input.read(buffer, 0, MiB, at));
          if (output) await io(() => output.write(buffer, 0, bytesRead, offset));
          bytes += bytesRead * (copy ? 2 : 1);
        }
      } finally {
        await input.close();
        await output?.close();
      }
    }
  };
  const ready = writeFile(source, Buffer.alloc(64 * MiB, 7), { mode: 0o600 });
  const loops = ready.then(() =>
    Promise.all([...Array(copies)].map((_, i) => loop(i, true)).concat([...Array(readers)].map((_, i) => loop(i, false)))),
  );
  return { ready, stop: async () => { running = false; await loops; return bytes; } };
}

/** `saturate`: two copies and two readers keep the default four threads busy; `oversubscribe`: 8 + 8. */
const loads = { none: [0, 0], saturate: [2, 2], oversubscribe: [8, 8] } as const;
interface Trial { readonly watches: number; readonly load: keyof typeof loads; readonly seconds: number }
async function trial({ watches, load, seconds }: Trial) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'beetle-guard-freshness-')));
  const user = `${process.getuid!()}:${process.getgid!()}`;
  const installationId = '00000000-0000-4000-8000-000000000010';
  const config = { installationId, stagingRoot: root, expectedDaemonId: 'synthetic-daemon', agentContainer: 'synthetic-agent',
    agentImageId: `sha256:${'c'.repeat(64)}`, user };
  try {
    const verified = await verifyInstallation({ configuration: config, transport: new Inspection(config), operation: { deadline: performance.now() + 5000 } });
    if (!verified.ok) throw new Error(`verifyInstallation: ${verified.reason}`);
    const manifest = fixture('manifest');
    const profile = { installationId, imageDigest: manifest.imageDigest,
      effectiveImage: { imageDigest: manifest.imageDigest, environment: ['PATH=/usr/bin'], defaultRuntime: 'runc' },
      entrypoint: manifest.entrypoint, user, stagingRoot: root, network: { profile: 'target-egress' as const, name: 'beetle-targets' },
      tmpfsBytes: MiB, maximumBudget: { ...fixture('offer').budget } };
    const budget = 8 * MiB;
    const stops: { index: number; reason: string; at: number; size: number }[] = [];
    let growthPath = '';
    const attempts: string[] = [];
    const guard = createOutputGuard({ root: verified.value, minimumFreeBytes: 64 * MiB, stop: async (key, reason) => {
      const index = attempts.indexOf(key.attemptId);
      stops.push({ index, reason, at: performance.now(), size: index === 0 ? (await stat(growthPath).catch(() => ({ size: -1 }))).size : -1 });
    } });
    const handles: OutputWatch[] = [];
    const requests: Parameters<typeof guard.watch>[0][] = [];
    let baseline = 0;
    for (let index = 0; index < watches; index++) {
      const offer = { ...fixture('offer'), attemptId: randomUUID() };
      attempts.push(offer.attemptId);
      const name = runtimeName({ ...offer, installationId, generation: 1 });
      const staged = { input: join(root, name, 'input'), output: join(root, name, 'output'), secrets: join(root, name, 'secrets') };
      await mkdir(join(root, name), { mode: 0o700 });
      await tree(staged.output, index === 0);
      if (index === 0) { growthPath = join(staged.output, 'd14', 'growing'); baseline = await allocated(staged.output); }
      const plan = prepareRuntime({ offer, manifest, profile, generation: 1, staged });
      if (!plan.ok) throw new Error(`prepareRuntime: ${plan.reason}`);
      const key = { organizationId: offer.organizationId, workspaceId: offer.workspaceId, attemptId: offer.attemptId, generation: 1 };
      // `recovered`: the guard refuses a ninth fresh watch (decision 063's backstop); recovered
      // work registers up to 64 and is scanned exactly like a fresh launch.
      requests.push({ key, plan: plan.value, outputBytes: index === 0 ? budget : offer.budget.outputBytes, recovered: true });
    }
    // Trees first, then the load, then every watch at once on a running guard: the worst case
    // for the first scan, as when runs start together.
    const [copies, readers] = loads[load];
    const pressure = copies + readers ? contention(root, copies, readers) : undefined;
    await pressure?.ready;
    await new Promise((r) => setTimeout(r, 500));
    guard.start();
    const registered = performance.now();
    for (const request of requests) handles.push(guard.watch(request));
    const first: number[] = [];
    const last = handles.map(() => null as number | null);
    const intervals: number[] = [];
    const ages: number[] = [];
    const started = performance.now();
    let crossedAt: number | null = null;
    let grown = 0;
    let growth: Promise<void> | undefined;
    while (performance.now() - started < seconds * 1000) {
      const now = performance.now();
      handles.forEach((watch, index) => {
        const known = watch.status().lastKnownAt;
        if (known !== null && known !== last[index]) {
          if (last[index] !== null) intervals.push(known - last[index]!);
          else first.push(known - registered);
          last[index] = known;
        }
        if (known !== null && !(index === 0 && stops.length)) ages.push(now - known);
      });
      // After a warm-up, watch 0 grows 256 KiB every 20 ms (12.5 MiB/s) until the guard stops it.
      if (!growth && now - started > (seconds * 1000) / 2) {
        growth = (async () => {
          const file = await open(growthPath, 'a', 0o600);
          try {
            while (!stops.some((s) => s.index === 0) && performance.now() - started < seconds * 1000) {
              await file.write(Buffer.alloc(256 * 1024, 1));
              grown += 256 * 1024;
              if (crossedAt === null && baseline + grown > budget) crossedAt = performance.now();
              await new Promise((r) => setTimeout(r, 20));
            }
          } finally { await file.close(); }
        })();
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    await growth;
    const loadBytes = await pressure?.stop();
    const growthStop = stops.find((s) => s.index === 0 && s.reason === 'output_limit');
    await guard.close();
    return {
      watches, load, seconds,
      firstFreshScan: summary(first),
      scanStartToStart: summary(intervals),
      sampledAge: summary(ages),
      neverFresh: last.filter((value) => value === null).length,
      otherStops: stops.filter((s) => s.index !== 0).map((s) => s.reason),
      overshoot: growthStop && crossedAt !== null
        ? { budgetBytes: budget, baselineChargedBytes: baseline, chargedAtStopBytes: baseline + growthStop.size,
            overshootBytes: baseline + growthStop.size - budget, crossingToStopMs: Math.round(growthStop.at - crossedAt) }
        : { stopped: false, grownBytes: grown },
      loadMiBPerSecond: loadBytes === undefined ? 0 : Math.round(loadBytes / MiB / seconds),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const [out, secondsArg, modeArg, watchArg] = process.argv.slice(2);
if (!out || !['paced', 'unpaced', undefined].includes(modeArg))
  throw new Error('usage: guard-pacing.ts <out.json> [seconds] [paced|unpaced] [8,16,32,64]');
const seconds = Number(secondsArg ?? 20);
paced = modeArg !== 'unpaced';
const counts = (watchArg ?? '8,16,32,64').split(',').map(Number);
const trials: Awaited<ReturnType<typeof trial>>[] = [];
for (const watches of counts) for (const load of Object.keys(loads) as (keyof typeof loads)[]) {
  const result = await trial({ watches, load, seconds });
  trials.push(result);
  process.stderr.write(`${JSON.stringify(result)}\n`);
}
const environment = { node: process.version, platform: platform(), release: release(), cpus: cpus().length,
  cpuModel: cpus()[0]?.model, uvThreadpoolSize: process.env.UV_THREADPOOL_SIZE ?? 'unset (4)',
  pacing: paced ? { tasks: pacer.limit } : 'unpaced' };
await writeFile(out, `${JSON.stringify({ environment, trials }, null, 2)}\n`);
