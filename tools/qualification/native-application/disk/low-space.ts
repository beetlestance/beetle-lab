import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { chmod, chown, mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { candidate } from '../load/candidate.js';
import { automaticSession } from '../compose/public.js';
import { setup, startBackend, type VolumeSpec } from './fixture.js';
import { removeOwned } from './cleanup.js';
import {
  admitted,
  expectedTier,
  fillerProgram,
  fillerResult,
  lowSpace,
  refusedForSpace,
  tierViewMatches,
  type Attempt,
  type Tier,
  type TierView,
} from './low-space-values.js';

/**
 * Decision 053, low space on the backend's data root: the installation volume is ext4 on a task-owned
 * 1 GiB loop device with a 128 MiB pool reserve. A filler brings free space into the reserve tier,
 * then under the floor, then removes itself. Each tier must show in status, capacity and readiness
 * (with `/healthz` at 200), refuse exactly its operations with 503 `capacity_unavailable`, keep
 * the others open, and reopen on its own once space is freed, with no backend restart.
 * Linux and root only; no user filesystem is touched.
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
const device = { image: join(evidence, 'low-space.img'), loop: '' };
let spec: VolumeSpec | undefined;
let status = 'failed';
let phase = 'device';
let cleanupVerified = false;
let backend: string | undefined;
const results: Record<string, unknown> = {};

async function createDevice(): Promise<VolumeSpec> {
  const file = await open(device.image, 'wx', 0o600);
  await file.truncate(lowSpace.imageBytes);
  await file.close();
  device.loop = host('losetup', ['--find', '--show', device.image]);
  assert.match(device.loop, /^\/dev\/loop[0-9]+$/);
  await writeFile(join(evidence, 'low-space-owner.json'), JSON.stringify(device), { flag: 'wx', mode: 0o600 });
  host('mkfs.ext4', ['-q', '-F', '-m', '0', device.loop]);
  const mount = await mkdtemp(join(evidence, 'mount-'));
  host('mount', [device.loop, mount]);
  try {
    await chown(mount, 1000, 1000);
    await chmod(mount, 0o700);
  } finally {
    host('umount', [mount]);
    await rm(mount, { recursive: true });
  }
  return { type: 'ext4', device: device.loop, o: 'rw,noatime' };
}
async function until<T>(deadlineMs: number, probe: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const end = performance.now() + deadlineMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    assert(performance.now() < end, 'Low-space harness deadline');
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
async function json(path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const reply = await fetch(f.origin + path, { signal: AbortSignal.timeout(5000) });
  return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
}
type Session = Awaited<ReturnType<typeof automaticSession>>;
async function view(session: Session): Promise<TierView> {
  const installation = await session.api.getInstallationStatus({});
  assert(installation.ok);
  const capacity = await json('/api/v2/capacity');
  const ready = await json('/health/ready');
  const health = await fetch(f.origin + '/healthz', { signal: AbortSignal.timeout(5000) });
  await health.body?.cancel();
  return {
    storageLow: (installation.value.storageLow ?? null) as Tier,
    capacityReason: (capacity.body.reason ?? null) as string | null,
    readyStatus: ready.status,
    readyReason: (ready.body.reason ?? null) as string | null,
    healthStatus: health.status,
  };
}
/** Brings free space to `target` (or removes the filler) and waits until every public read shows the tier. */
async function reach(
  session: Session,
  configured: ReturnType<typeof setup>,
  step: { action: 'fill' | 'free'; target?: number },
) {
  const args = [...configured.base, '--entrypoint', 'node', configured.image, '-e', fillerProgram, f.home, step.action];
  const filled = fillerResult(f.docker.run([...args, ...(step.target === undefined ? [] : [String(step.target)])]));
  const tier = expectedTier(filled.availableBytes);
  const seen = await until(lowSpace.settleMs, async () => {
    const current = await view(session);
    return tierViewMatches(current, tier) ? current : undefined;
  });
  return { availableBytes: filled.availableBytes, tier, seen };
}
function attempt(reply: { ok: boolean; error?: unknown }): Attempt {
  if (reply.ok) return { status: 201, code: null };
  const error = reply.error as { status?: number; protocol?: { code?: string } };
  return { status: error.status ?? 0, code: error.protocol?.code ?? null };
}
async function workspace(session: Session) {
  const organization = await session.api.createOrganization({
    body: { scope: { kind: 'installation' }, requestId: randomUUID(), name: 'Low space', slug: 'low-space' },
  });
  assert(organization.ok);
  const organizationId = organization.value.id;
  const created = await session.api.createWorkspace({
    params: { organizationId },
    body: { scope: { kind: 'organization', organizationId }, requestId: randomUUID(), name: 'Low space' },
  });
  assert(created.ok);
  const params = { organizationId, workspaceId: created.value.id };
  return { params, scope: { kind: 'workspace' as const, ...params }, rootFolderId: created.value.rootFolderId };
}
type Place = Awaited<ReturnType<typeof workspace>>;
const bytes = new Uint8Array(1024).fill(0x62);
const sha256 = createHash('sha256').update(bytes).digest('hex');
async function tryInput(session: Session, place: Place): Promise<Attempt> {
  const body = {
    scope: place.scope,
    requestId: randomUUID(),
    name: `Input ${randomUUID()}`,
    bytes: bytes.length,
    sha256,
  };
  return attempt(await session.api.createInput({ params: place.params, body }));
}
async function tryFolder(session: Session, place: Place): Promise<Attempt> {
  const body = {
    scope: place.scope,
    requestId: randomUUID(),
    name: `Folder ${randomUUID().slice(0, 8)}`,
    parentFolderId: place.rootFolderId,
  };
  return attempt(await session.api.createFolder({ params: place.params, body }));
}
async function tryRead(session: Session, place: Place): Promise<Attempt> {
  const listed = await session.api.listFolders({ params: place.params, query: { limit: 10 } });
  return listed.ok ? { status: 200, code: null } : attempt(listed);
}
function running(id: string) {
  const state = f.docker.json<{ State: { Status: string }; RestartCount: number }[]>(['inspect', id])[0]!;
  return { status: state.State.Status, restarts: state.RestartCount };
}

try {
  spec = await createDevice();
  phase = 'provision';
  const configured = setup(f, owner.owner, spec, lowSpace.reserveBytes);
  await writeFile(
    join(evidence, 'installation-owner.json'),
    JSON.stringify({ project: f.project, installationId: configured.installationId }),
    { flag: 'wx', mode: 0o600 },
  );
  phase = 'backend-start';
  backend = startBackend(f, owner.owner, configured.volume, configured.network);
  const session = await until(60000, async () => automaticSession(f.origin).catch(() => undefined));
  const place = await workspace(session);
  const roomy = await until(lowSpace.settleMs, async () => {
    const current = await view(session);
    return tierViewMatches(current, null) ? current : undefined;
  });
  results.roomy = roomy;

  phase = 'reserve-tier';
  results.reserve = await reach(session, configured, { action: 'fill', target: lowSpace.reserveTargetBytes });
  const reserve = {
    input: await tryInput(session, place),
    folder: await tryFolder(session, place),
    read: await tryRead(session, place),
  };
  results.reserveAttempts = reserve;
  assert(refusedForSpace(reserve.input) && admitted(reserve.folder) && admitted(reserve.read));

  phase = 'floor-tier';
  results.floor = await reach(session, configured, { action: 'fill', target: lowSpace.floorTargetBytes });
  const floor = {
    input: await tryInput(session, place),
    folder: await tryFolder(session, place),
    read: await tryRead(session, place),
  };
  results.floorAttempts = floor;
  assert(refusedForSpace(floor.input) && refusedForSpace(floor.folder) && admitted(floor.read));

  phase = 'freed';
  results.freed = await reach(session, configured, { action: 'free' });
  const freed = { input: await tryInput(session, place), folder: await tryFolder(session, place) };
  results.freedAttempts = freed;
  assert(admitted(freed.input) && admitted(freed.folder));
  results.backend = running(backend);
  assert.deepEqual(results.backend, { status: 'running', restarts: 0 });
  status = 'passed';
} catch (error) {
  process.exitCode = 1;
  await writeFile(
    join(evidence, 'failure-private.txt'),
    String(error instanceof Error ? error.stack : error).slice(0, 16384),
    { flag: 'wx', mode: 0o600 },
  );
} finally {
  if (backend) {
    try {
      const logs = f.docker.logs(backend);
      await writeFile(join(evidence, 'backend-private.log'), logs, { flag: 'wx', mode: 0o600 });
      if (status !== 'passed')
        for (const line of logs.trimEnd().split('\n').slice(-80)) process.stderr.write(line.slice(0, 400) + '\n');
    } catch {
      results.logsUnavailable = true;
    }
  }
  try {
    if (spec) removeOwned(f.docker, owner, spec);
    if (device.loop) host('losetup', ['--detach', device.loop]);
    await rm(device.image, { force: true });
    cleanupVerified = true;
  } catch {
    status = 'failed';
    process.exitCode = 1;
  }
  const outcome = { status, phase, cleanupVerified, sourceRevision: f.revision, architecture: f.architecture, results };
  await writeFile(
    join(evidence, 'outcome-private.json'),
    JSON.stringify({ ...outcome, imageIds: f.imageIds }, null, 2),
    { flag: 'wx', mode: 0o600 },
  );
  await writeFile(join(evidence, 'low-space-public.json'), JSON.stringify(outcome, null, 2), {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(JSON.stringify(outcome));
}
