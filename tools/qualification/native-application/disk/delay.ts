import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { captureBundle } from '../../../delivery/bundle.js';
import { readDeliveryJson } from '../../../delivery/files.js';
import { Docker } from '../../docker.js';
import { delayTable, fsyncSummary, profileVerdict, startedProject } from './delay-values.js';

/**
 * Native slow-but-progressing storage (decision 042). The qualification home,
 * and so the one installation data volume that the backend and the agent share (decision 037),
 * is ext4 on a task-owned device-mapper `delay` device: every read and write waits DELAY_MS.
 * On it, the unchanged Compose profiles must pass: a fresh install with a run, an export and
 * restarts (compose/smoke.ts), and an upgrade from the latest release with a run on each side
 * (compose/upgrade.ts). The stall profile (stall.ts) covers a device that stops; this one
 * covers a device that is slow but keeps going. Linux and root only; no user file is touched.
 */
const [bundlePath, output, context = 'default', extra] = process.argv.slice(2);
assert(bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra);
assert(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(context));
const evidence: string = output;
const previousCompose = process.env.BEETLE_UPGRADE_FROM_COMPOSE ?? '';
assert(isAbsolute(previousCompose), 'BEETLE_UPGRADE_FROM_COMPOSE must be an absolute path');
// On ubuntu-24.04 ext4, 15 ms per I/O measured a 62 ms fsync p50 (about four serial I/Os). The
// candidate's startup counts no-progress time (decision 041), but upgrade.ts first installs the
// latest published release, and 2.1.0 still fails a start that takes 5 s in total: about 86 ms
// per fsync for its 58-fsync fresh metadata database, before worker boot. 10 ms (about 41 ms
// per fsync, about 2.4 s of those fsyncs) is twice the old default and keeps half that budget
// free. Raise it to 15 ms once the latest release starts progress-based (backlog).
const delayMs = Number(process.env.BEETLE_STORAGE_DELAY_MS ?? '10');
assert(Number.isSafeInteger(delayMs) && delayMs >= 1 && delayMs <= 100);
assert(/^v24\./.test(process.version) && process.platform === 'linux' && process.getuid?.() === 0);

const host = (command: string, args: string[]) =>
  execFileSync(command, args, { encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 20 }).trim();
const bundle = captureBundle(await readDeliveryJson(bundlePath));
const roles = ['frontend', 'backend', 'agent', 'installer', 'engine', 'export'] as const;
const images = roles.map((role) => bundle.references[role]);
const docker = new Docker(context);
await mkdir(evidence, { mode: 0o700 });
const device = {
  name: `beetle-delay-${randomUUID().slice(0, 8)}`,
  image: join(evidence, 'delay.img'),
  mount: join(evidence, 'volume'),
  loop: '',
  created: false,
  mounted: false,
};
await writeFile(join(evidence, 'delay-owner.json'), JSON.stringify(device), { flag: 'wx', mode: 0o600 });
const projects: string[] = [];
const results: Record<string, unknown> = {};
let status = 'failed';
let phase = 'device';
let cleanupVerified = false;

/** 4 GiB sparse: room for the 2 GiB storage pool and the 256 MiB free-space reserve. */
async function createDevice() {
  const file = await open(device.image, 'wx', 0o600);
  await file.truncate(4 * 1024 * 1024 * 1024);
  await file.close();
  device.loop = host('losetup', ['--find', '--show', device.image]);
  assert.match(device.loop, /^\/dev\/loop[0-9]+$/);
  await writeFile(join(evidence, 'delay-owner.json'), JSON.stringify(device), { mode: 0o600 });
  // Format before the delay is in place; only the installation's own I/O is measured slow.
  host('mkfs.ext4', ['-q', '-F', device.loop]);
  const sectors = host('blockdev', ['--getsz', device.loop]);
  host('modprobe', ['dm-delay']);
  host('dmsetup', ['create', device.name, '--table', delayTable(sectors, device.loop, delayMs)]);
  device.created = true;
  await mkdir(device.mount, { mode: 0o700 });
  host('mount', ['-o', 'noatime', `/dev/mapper/${device.name}`, device.mount]);
  device.mounted = true;
  await chmod(device.mount, 0o755);
}

/** Write-and-fsync latency of the delayed filesystem, so the record shows it really was slow. */
async function probe(): Promise<ReturnType<typeof fsyncSummary>> {
  const path = join(device.mount, 'fsync-probe');
  const file = await open(path, 'wx', 0o600);
  const samples: number[] = [];
  try {
    for (let index = 0; index < 16; index++) {
      await file.write(Buffer.alloc(4096, index), 0, 4096, index * 4096);
      const started = performance.now();
      await file.sync();
      samples.push(performance.now() - started);
    }
  } finally {
    await file.close();
    await rm(path);
  }
  return fsyncSummary(samples);
}

/** Runs one unchanged Compose profile with its evidence root, and so BEETLE_HOME, on the device. */
async function profile(script: string, deadlineMs: number) {
  const started = performance.now();
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', `tools/qualification/native-application/compose/${script}`, ...images, context],
    {
      // One upgrade pass measures the slow disk; the floor pass stays in the container lane.
      env: {
        ...process.env,
        TMPDIR: device.mount,
        BEETLE_QUALIFICATION_REVISION: bundle.revision,
        BEETLE_UPGRADE_FLOOR: 'skip',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
      timeout: deadlineMs,
      killSignal: 'SIGKILL',
    },
  );
  child.stdout.setEncoding('utf8');
  let pending = '';
  child.stdout.on('data', (chunk: string) => {
    process.stdout.write(chunk);
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      const project = startedProject(line);
      if (project && !projects.includes(project)) projects.push(project);
    }
  });
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  return { exitCode: code, seconds: Math.round((performance.now() - started) / 100) / 10 };
}

async function evidenceRoots() {
  const names = await readdir(device.mount);
  return names.filter((name) => name.startsWith('beetle-compose-evidence-')).map((name) => join(device.mount, name));
}
/**
 * The closed status and phase a profile wrote under its own evidence root on the device. Its
 * failure text goes to the job log only, like compose/failure-logs.ts, never the public record.
 */
async function written(file: string): Promise<{ status: unknown; phase: unknown }[]> {
  const rows = [];
  for (const root of await evidenceRoots()) {
    try {
      const row = JSON.parse(await readFile(join(root, file), 'utf8')) as Record<string, unknown>;
      rows.push({ status: row.status, phase: row.phase });
      if (row.status !== 'passed') process.stderr.write(`${file}: ${String(row.failure ?? '-').slice(0, 1024)}\n`);
    } catch {
      // Another profile's root, or a profile that died before writing.
    }
  }
  return rows;
}
/** The container log tails each failed profile's own cleanup saved, before the device goes. */
async function printFailureLogs() {
  for (const root of await evidenceRoots())
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'tools/qualification/native-application/compose/failure-logs.ts', root],
      { stdio: ['ignore', 'inherit', 'inherit'], timeout: 60000 },
    );
}

/** A profile that died before its own cleanup leaves its project; remove only what it owns. */
function removeProject(project: string) {
  assert.match(project, /^beetle-qual-[a-f0-9]{8}$/);
  const ids = docker
    .run(['ps', '-aq', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`])
    .split('\n')
    .filter(Boolean);
  if (ids.length) docker.run(['rm', '-f', ...ids]);
  for (const volume of docker
    .run(['volume', 'ls', '-q', '--filter', `name=^${project}-`])
    .split('\n')
    .filter(Boolean))
    docker.run(['volume', 'rm', volume]);
  for (const network of docker
    .run(['network', 'ls', '-q', '--filter', `label=com.docker.compose.project=${project}`])
    .split('\n')
    .filter(Boolean))
    docker.run(['network', 'rm', network]);
}

try {
  await createDevice();
  phase = 'probe';
  results.fsyncBefore = await probe();
  phase = 'fresh-install';
  const fresh = await profile('smoke.ts', 1_200_000);
  results.freshInstall = { ...fresh, outcome: await written('outcome.json') };
  phase = 'upgrade';
  const upgrade = await profile('upgrade.ts', 1_200_000);
  results.upgrade = { ...upgrade, outcome: await written('upgrade-evidence.json') };
  phase = 'probe-after';
  results.fsyncAfter = await probe();
  status = profileVerdict({
    delayMs,
    fsyncBefore: results.fsyncBefore as ReturnType<typeof fsyncSummary>,
    freshExit: fresh.exitCode,
    upgradeExit: upgrade.exitCode,
  });
  if (status === 'passed') phase = 'cleanup';
  else process.exitCode = 1;
} catch (error) {
  process.exitCode = 1;
  await writeFile(
    join(evidence, 'failure-private.txt'),
    String(error instanceof Error ? error.stack : error).slice(0, 16384),
    { flag: 'wx', mode: 0o600 },
  );
} finally {
  if (status !== 'passed' && device.mounted) await printFailureLogs().catch(() => undefined);
  try {
    for (const project of projects) removeProject(project);
    if (device.mounted) {
      host('umount', [device.mount]);
      device.mounted = false;
    }
    if (device.created) {
      host('dmsetup', ['remove', device.name]);
      device.created = false;
    }
    if (device.loop) host('losetup', ['--detach', device.loop]);
    await rm(device.image, { force: true });
    cleanupVerified = true;
  } catch (error) {
    results.cleanupFailure = error instanceof Error ? error.message.slice(0, 1024) : 'Unknown cleanup failure';
    status = 'failed';
    process.exitCode = 1;
  }
  const outcome = {
    status,
    phase,
    delayMs,
    cleanupVerified,
    sourceRevision: bundle.revision,
    architecture: bundle.architecture,
    harnessNode: process.version,
    results,
  };
  await writeFile(join(evidence, 'delay-public.json'), JSON.stringify(outcome, null, 2), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(outcome));
}
