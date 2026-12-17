/**
 * Measures the stopped-history recovery read on an output root written by archive.ts, in a fresh
 * process, with the agent's real code path after its custody checks:
 *
 *   agent   readStoppedHistory (slot selection, full sequential verification of both prefixes,
 *           sampling to <= 900 windows) then encodeLiveMetricHistory, as recoverStoppedObservation does;
 *   backend captureStoredStoppedObservation, the check the backend makes before it stores the row.
 *
 *   node --expose-gc recovery.mjs <directory> <out.json> <repeats>
 *
 * Readings per repeat: wall time, process CPU (user + system), peak RSS / heap / external from a 10 ms
 * sampler, event-loop delay (max, p99) during the read, and the cgroup's memory.peak and OOM events
 * when /sys/fs/cgroup is readable (the container run).
 *
 * BALLAST_MIB=<n> first retains about n MiB of small heap strings, so the process starts near the
 * agent's observed resident size instead of an idle harness's. CONTEND=<n> starts n busy-loop child
 * processes in the same container for the whole measurement, standing in for other agent work that
 * shares its one CPU.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { encodeLiveMetricHistory } from '@beetle/contracts/api';
import { captureStoredStoppedObservation } from '@beetle/contracts/output-source';
import type { K6LiveApproval } from '@beetle/contracts/k6-live';
import { readStoppedHistory } from '../../../../agent/src/collection/live-history/index.js';
import { snapshotRootIdentity } from '../../../../agent/src/collection/root/index.js';

const MiB = 1024 * 1024;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const mib = (bytes: number) => Math.round((bytes / MiB) * 10) / 10;

function cgroup(name: string): string | undefined {
  try {
    return readFileSync(`/sys/fs/cgroup/${name}`, 'utf8').trim();
  } catch {
    return undefined;
  }
}
const oomKills = () => /oom_kill (\d+)/.exec(cgroup('memory.events') ?? '')?.[1];

class Sampler {
  rss = 0;
  heap = 0;
  external = 0;
  private readonly timer: NodeJS.Timeout;
  constructor() {
    this.sample();
    this.timer = setInterval(() => this.sample(), 10);
  }
  sample(): void {
    const m = process.memoryUsage();
    this.rss = Math.max(this.rss, m.rss);
    this.heap = Math.max(this.heap, m.heapUsed);
    this.external = Math.max(this.external, m.external + m.arrayBuffers);
  }
  stop() {
    clearInterval(this.timer);
    this.sample();
    return { peakRssMiB: mib(this.rss), peakHeapUsedMiB: mib(this.heap), peakExternalMiB: mib(this.external) };
  }
}

async function timed<T>(work: () => Promise<T> | T) {
  globalThis.gc?.();
  const before = process.memoryUsage();
  const cpu = process.cpuUsage();
  const delay = monitorEventLoopDelay({ resolution: 5 });
  delay.enable();
  const sampler = new Sampler();
  const start = performance.now();
  const value = await work();
  const wallMs = Math.round(performance.now() - start);
  const used = process.cpuUsage(cpu);
  delay.disable();
  const memory = sampler.stop();
  return {
    value,
    reading: {
      wallMs,
      cpuMs: Math.round((used.user + used.system) / 1000),
      baselineRssMiB: mib(before.rss),
      ...memory,
      rssGrowthMiB: mib(Math.max(0, memory.peakRssMiB * MiB - before.rss)),
      loopDelayMaxMs: Math.round(delay.max / 1e5) / 10,
      loopDelayP99Ms: Math.round(delay.percentile(99) / 1e5) / 10,
    },
  };
}

async function recover(root: string, approval: K6LiveApproval, admitted: number) {
  const stat = lstatSync(root, { bigint: true });
  const read = readStoppedHistory({
    root: snapshotRootIdentity(root, process.getuid!(), stat),
    approval,
    maximumBytes: admitted,
    deadline: performance.now() + 30_000,
  });
  const result = await read.result;
  await read.close();
  if (!result.ok) return { failed: result.reason };
  const json = new TextDecoder().decode(encodeLiveMetricHistory(result.value, hash, approval.scope));
  return { json, digest: hash(json), bytes: Buffer.byteLength(json), samples: result.value.samples.length };
}

/** Retained for the whole process so collection keeps marking it, as the agent's own heap would be. */
const ballast: string[] = [];
function fill(mebibytes: number): void {
  for (let i = 0; i < mebibytes * 1024; i++) ballast.push(`${i}:`.padEnd(1000, 'x'));
}

type Meta = { approval: K6LiveApproval; admittedBytes: number } & Record<string, unknown>;

/** One agent recovery, then the backend's check of the observation it would send. */
async function repeatOnce(directory: string, meta: Meta, repeat: number) {
  const agent = await timed(() => recover(join(directory, 'archive'), meta.approval, meta.admittedBytes));
  // A failed read records no history for the run; the reading still shows what the attempt cost.
  if ('failed' in agent.value) return { repeat, failed: agent.value.failed, agent: agent.reading };
  const { samples, ...observation } = agent.value;
  const identity = {
    ...meta.approval.scope,
    generation: 1 as const,
    intentDigest: hash('intent'),
    journalAuthority: hash('journal'),
  };
  const backend = await timed(() => captureStoredStoppedObservation(observation, identity, hash));
  if (backend.value.digest !== observation.digest) throw new Error('backend rejected the observation');
  const peak = cgroup('memory.peak');
  return {
    repeat,
    historyBytes: observation.bytes,
    samples,
    agent: agent.reading,
    backend: backend.reading,
    cgroupMemoryPeakMiB: peak ? mib(Number(peak)) : null,
  };
}

function environment() {
  return {
    ballastMiB: Number(process.env.BALLAST_MIB ?? 0),
    contend: Number(process.env.CONTEND ?? 0),
    cgroupCpuMax: cgroup('cpu.max') ?? null,
    cgroupMemoryMax: cgroup('memory.max') ?? null,
    uvThreadpool: process.env.UV_THREADPOOL_SIZE ?? '4',
  };
}

async function main(): Promise<void> {
  const [directory, out, count] = process.argv.slice(2);
  if (!directory || !out) throw new Error('usage: recovery <directory> <out.json> [repeats]');
  const { contend, ...settings } = environment();
  fill(settings.ballastMiB);
  globalThis.gc?.();
  const rssAfterBallastMiB = mib(process.memoryUsage().rss);
  const contenders = Array.from({ length: contend }, () =>
    spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' }),
  );
  const meta = JSON.parse(readFileSync(join(directory, 'meta.json'), 'utf8')) as Meta;
  const repeats: unknown[] = [];
  for (let i = 1; i <= Number(count || 3); i++) {
    repeats.push(await repeatOnce(directory, meta, i));
    process.stdout.write(JSON.stringify(repeats.at(-1)) + '\n');
  }
  for (const child of contenders) child.kill('SIGKILL');
  const shape = Object.fromEntries(Object.entries(meta).filter(([key]) => key !== 'approval' && key !== 'subsetText'));
  const report = {
    node: process.version,
    arch: process.arch,
    ...settings,
    oomKills: oomKills() ?? null,
    rssAfterBallastMiB,
    contenders: contenders.length,
    shape,
    repeats,
  };
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
}

await main();
