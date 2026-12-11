import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, chown, mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { candidate } from '../load/candidate.js';
import { automaticSession } from '../compose/public.js';
import { setup, startBackend, type VolumeSpec } from './fixture.js';
import { removeOwned } from './cleanup.js';

/**
 * Native filesystem stall: the backend's installation volume is ext4 on a task-owned
 * device-mapper device. Suspending it without flush makes the next metadata fsync block in
 * the kernel. The no-progress watchdog must fail the request closed, and after the device
 * resumes and the backend restarts, the stored state must be intact and the same request
 * must replay to one result. Linux and root only; no user filesystem is touched.
 */
const [bundlePath, output, context = 'default', extra] = process.argv.slice(2);
assert(bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra);
const evidence: string = output;
assert(/^v24\./.test(process.version) && process.platform === 'linux' && process.getuid?.() === 0);
const host = (command: string, args: string[]) =>
  execFileSync(command, args, { encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 20 }).trim();
const { f } = await candidate(bundlePath, context);
await mkdir(evidence, { mode: 0o700 });
const owner = { root: f.root, project: f.project, revision: f.revision, owner: randomUUID() };
await writeFile(join(evidence, 'owner.json'), JSON.stringify(owner), { flag: 'wx', mode: 0o600 });
const device = { name: `beetle-stall-${f.instance}`, image: join(evidence, 'stall.img'), loop: '', suspended: false };
const spec: VolumeSpec = { type: 'ext4', device: `/dev/mapper/${device.name}`, o: 'rw,noatime' };
let status = 'failed';
let phase = 'device';
let cleanupVerified = false;
let backend: string | undefined;
const results: Record<string, unknown> = {};

async function createDevice() {
  const file = await open(device.image, 'wx', 0o600);
  await file.truncate(256 * 1024 * 1024);
  await file.close();
  device.loop = host('losetup', ['--find', '--show', device.image]);
  assert.match(device.loop, /^\/dev\/loop[0-9]+$/);
  await writeFile(join(evidence, 'stall-owner.json'), JSON.stringify(device), { flag: 'wx', mode: 0o600 });
  const sectors = host('blockdev', ['--getsz', device.loop]);
  assert.match(sectors, /^[1-9][0-9]*$/);
  host('dmsetup', ['create', device.name, '--table', `0 ${sectors} linear ${device.loop} 0`]);
  host('mkfs.ext4', ['-q', '-F', spec.device]);
  const mount = await mkdtemp(join(evidence, 'mount-'));
  host('mount', [spec.device, mount]);
  try {
    await chown(mount, 1000, 1000);
    await chmod(mount, 0o700);
  } finally {
    host('umount', [mount]);
    await rm(mount, { recursive: true });
  }
}
function suspend() {
  host('dmsetup', ['suspend', '--noflush', '--nolockfs', device.name]);
  device.suspended = true;
}
function resume() {
  host('dmsetup', ['resume', device.name]);
  device.suspended = false;
}
function state(id: string) {
  return f.docker.json<{ State: { Status: string; ExitCode: number } }[]>(['inspect', id])[0]!.State;
}
async function until<T>(deadlineMs: number, probe: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const end = performance.now() + deadlineMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    assert(performance.now() < end, 'Stall harness deadline');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
/** The backend-only installation has no agent, so readiness is any non-5xx API answer. */
async function ready() {
  await until(60000, async () => {
    try {
      const reply = await fetch(f.origin + '/api/v2/auth/session', { signal: AbortSignal.timeout(2000) });
      await reply.body?.cancel();
      return reply.status < 500 ? true : undefined;
    } catch {
      return undefined;
    }
  });
}

try {
  await createDevice();
  phase = 'provision';
  const configured = setup(f, owner.owner, spec);
  await writeFile(
    join(evidence, 'installation-owner.json'),
    JSON.stringify({ project: f.project, installationId: configured.installationId }),
    { flag: 'wx', mode: 0o600 },
  );
  phase = 'backend-start';
  backend = startBackend(f, owner.owner, configured.volume, configured.network);
  await ready();
  const first = await automaticSession(f.origin);
  const organization = await first.api.createOrganization({
    body: { scope: { kind: 'installation' }, requestId: randomUUID(), name: 'Stall check', slug: 'stall-check' },
  });
  assert(organization.ok);
  const organizationId = organization.value.id;
  const body = {
    scope: { kind: 'organization' as const, organizationId },
    requestId: randomUUID(),
    name: 'Written during a stall',
  };

  phase = 'stalled-write';
  suspend();
  const started = performance.now();
  let stalled: { ok: boolean; status?: number; code?: string; transport?: boolean };
  try {
    const reply = await first.api.createWorkspace({
      params: { organizationId },
      body,
      signal: AbortSignal.timeout(30000),
    });
    stalled = reply.ok
      ? { ok: true }
      : {
          ok: false,
          ...('status' in reply.error && typeof reply.error.status === 'number' ? { status: reply.error.status } : {}),
          ...(reply.error.kind === 'protocol' && reply.error.protocol ? { code: reply.error.protocol.code } : {}),
          transport: reply.error.kind !== 'protocol',
        };
  } catch {
    stalled = { ok: false, transport: true };
  }
  results.stalledWrite = { ...stalled, seconds: Math.round((performance.now() - started) / 100) / 10 };
  assert.equal(stalled.ok, false, 'A write on a stalled filesystem must not report success');
  // The API client gives up after 2 s; hold the stall past the 5 s progress watchdog.
  const watchdog = /"component":"metadata","event":"worker_failed"/;
  results.watchdogWhileSuspended = await until(20000, () =>
    watchdog.test(f.docker.logs(backend!)) ? true : performance.now() - started > 15000 ? false : undefined,
  );
  results.backendWhileSuspended = state(backend).Status;

  phase = 'resume';
  resume();
  results.backendAfterResume = state(backend).Status;
  const exited = await until(60000, () => {
    const current = state(backend!);
    return current.Status === 'exited' ? current : undefined;
  });
  results.backendExit = exited.ExitCode;
  assert.notEqual(exited.ExitCode, 0);
  const logs = f.docker.logs(backend);
  const failure = /"component":"metadata","event":"worker_failed","reason":"([a-z_]+)"/.exec(logs);
  results.workerFailure = failure?.[1] ?? null;
  assert.equal(results.workerFailure, 'progress_timeout');

  phase = 'restart-and-replay';
  f.docker.run(['start', backend]);
  await ready();
  const second = await automaticSession(f.origin);
  const replay = await second.api.createWorkspace({ params: { organizationId }, body });
  assert(replay.ok, 'The same request must replay or complete once after recovery');
  const again = await second.api.createWorkspace({ params: { organizationId }, body });
  assert(again.ok && again.value.id === replay.value.id);
  const listed = await second.api.listWorkspaces({ params: { organizationId }, query: { limit: 100 } });
  assert(listed.ok);
  const named = listed.value.items.filter((item) => item.name === body.name);
  assert.equal(named.length, 1);
  const organizations = await second.api.listOrganizations({ query: { limit: 100 } });
  assert(organizations.ok && organizations.value.items.some((item) => item.id === organizationId));
  results.recovered = { workspaces: named.length, organizationKept: true };
  status = 'passed';
} catch (error) {
  process.exitCode = 1;
  await writeFile(
    join(evidence, 'failure-private.txt'),
    String(error instanceof Error ? error.stack : error).slice(0, 16384),
    { flag: 'wx', mode: 0o600 },
  );
} finally {
  if (device.suspended) {
    try {
      resume();
    } catch {
      results.resumeFailed = true;
    }
  }
  if (backend) {
    try {
      const logs = f.docker.logs(backend);
      await writeFile(join(evidence, 'backend-private.log'), logs, { flag: 'wx', mode: 0o600 });
      // Like compose/failure-logs.ts: a failed CI run prints the synthetic backend's log tail.
      if (status !== 'passed')
        for (const line of logs.trimEnd().split('\n').slice(-80)) process.stderr.write(line.slice(0, 400) + '\n');
    } catch {
      results.logsUnavailable = true;
    }
  }
  try {
    removeOwned(f.docker, owner, spec);
    if (device.loop) {
      host('dmsetup', ['remove', device.name]);
      host('losetup', ['--detach', device.loop]);
    }
    await rm(device.image, { force: true });
    cleanupVerified = true;
  } catch {
    status = 'failed';
    process.exitCode = 1;
  }
  const outcome = {
    status,
    phase,
    cleanupVerified,
    sourceRevision: f.revision,
    architecture: f.architecture,
    harnessNode: process.version,
    results,
  };
  await writeFile(
    join(evidence, 'outcome-private.json'),
    JSON.stringify({ ...outcome, imageIds: f.imageIds }, null, 2),
    { flag: 'wx', mode: 0o600 },
  );
  await writeFile(join(evidence, 'stall-public.json'), JSON.stringify(outcome, null, 2), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(outcome));
}
