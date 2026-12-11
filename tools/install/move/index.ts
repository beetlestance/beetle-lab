import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { validatePrimitive } from '@beetle/contracts';
import { MoveBlockedError, ProvisionError } from '../types.js';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { canonical, capture } from '../src/capture.js';
import { readInstalled } from '../upgrade/apply.js';
import { copyFile, names, privateDirectory, readPrivate, removeOwned, stat, syncDirectory } from '../upgrade/files.js';
import { checkOperation, unsafe, upgradeNative, writePrivate } from '../upgrade/files.js';
import type { Operation } from '../upgrade/files.js';
import { acquireLeases, dockerBlockers, inspectSchemas } from '../upgrade/quiescence.js';

/** Everything a Compose installation home may hold (decision 037). */
export const HOME_ENTRIES: readonly string[] = ['data', 'bootstrap.sqlite', 'upgrade', 'origin'];
const LIMITS = { entries: 200_000, bytes: 256 * 1024 ** 3 };
const RECORD_BYTES = 65_536;

export interface MoveArguments {
  readonly operationId: string;
}
/** `['move-data', '--operation-id', <uuid>]`; anything else is not this command. */
export function moveArguments(args: readonly string[]): MoveArguments | undefined {
  if (args[0] !== 'move-data') return undefined;
  if (args.length !== 3 || args[1] !== '--operation-id' || !validatePrimitive('uuid', args[2]).ok)
    throw new ProvisionError('invalid_input');
  return { operationId: args[2]! };
}
export interface MoveRecord {
  readonly version: 1;
  readonly operationId: string;
  readonly state: 'copying' | 'blocked' | 'moved';
  readonly entries: number;
  readonly bytes: number;
  /** Digest of the sorted entry list (path, kind, mode, size, sha256) verified in the volume. */
  readonly manifestDigest: string | null;
  readonly updatedAt: string;
}
interface Entry {
  readonly path: string;
  readonly kind: 'directory' | 'file';
  readonly mode: number;
  readonly size: number;
  readonly sha256: string | null;
}
const recordPath = (home: string) => join(home, 'move', 'record.json');
export async function readMoveRecord(home: string): Promise<MoveRecord | undefined> {
  const bytes = await readPrivate(recordPath(home), RECORD_BYTES);
  if (!bytes) return undefined;
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as MoveRecord;
  if (value?.version !== 1 || !['copying', 'blocked', 'moved'].includes(value.state))
    throw new ProvisionError('recovery_required');
  return value;
}
async function writeRecord(home: string, record: Omit<MoveRecord, 'version' | 'updatedAt'>): Promise<void> {
  await privateDirectory(join(home, 'move'), true);
  const value: MoveRecord = { version: 1, ...record, updatedAt: new Date().toISOString() };
  await writePrivate(recordPath(home), Buffer.from(JSON.stringify(value)));
}
/** Setup refuses a volume holding an unfinished move; the operator reruns `move-data`. */
export async function assertMoveSettled(home: string): Promise<void> {
  const record = await readMoveRecord(home);
  if (record && record.state !== 'moved') throw new ProvisionError('move_required');
}
/** Backend-readable projection of a settled move (decision 038); the record itself stays here. */
export const MOVE_FACT_PATH = ['data', 'backend', 'move.json'] as const;
/**
 * The backend sees only `data/backend`, so setup projects `{version, operationId, movedAt}` there
 * once the move is settled. Its removal authority for copied outputs is bounded by `movedAt`.
 */
export async function projectMoveFact(home: string): Promise<void> {
  const record = await readMoveRecord(home);
  if (record?.state !== 'moved') return;
  const bytes = Buffer.from(JSON.stringify({ version: 1, operationId: record.operationId, movedAt: record.updatedAt }));
  const path = join(home, ...MOVE_FACT_PATH);
  const existing = await readPrivate(path, RECORD_BYTES);
  if (existing && Buffer.from(existing).equals(bytes)) return;
  await writePrivate(path, bytes);
}
/** A fresh volume beside a pre-volume host folder must be moved, never initialized over. */
export async function assertNoHostData(hostHome: string | undefined): Promise<void> {
  if (!hostHome || !(await stat(hostHome))) return;
  const found = await names(hostHome, 64);
  if (found.includes('data') || found.includes('bootstrap.sqlite')) throw new ProvisionError('move_required');
}
interface Walk {
  readonly entries: Entry[];
  bytes: number;
  readonly operation: Operation;
}
function charge(walk: Walk, entry: Entry): void {
  walk.entries.push(entry);
  walk.bytes += entry.size;
  if (walk.entries.length > LIMITS.entries || walk.bytes > LIMITS.bytes) throw new ProvisionError('upgrade_blocked');
  checkOperation(walk.operation);
}
const modeOf = (info: { mode: bigint }) => Number(info.mode & 0o777n);
/** Directories and regular single-link files only; bytes and modes kept, owned by this identity. */
async function copyEntry(source: string, destination: string, path: string, walk: Walk): Promise<void> {
  const info = await stat(source);
  unsafe(info && !info.isSymbolicLink() && (info.isDirectory() || info.isFile()));
  if (info.isFile()) {
    const copied = await copyFile(source, destination, walk.operation);
    await upgradeNative.chmod(destination, modeOf(info));
    charge(walk, { path, kind: 'file', mode: modeOf(info), ...copied });
    return;
  }
  await upgradeNative.mkdir(destination, { mode: 0o700 });
  charge(walk, { path, kind: 'directory', mode: modeOf(info), size: 0, sha256: null });
  for (const name of await names(source, LIMITS.entries))
    await copyEntry(join(source, name), join(destination, name), `${path}/${name}`, walk);
  await syncDirectory(destination);
  await upgradeNative.chmod(destination, modeOf(info));
}
async function hashFile(path: string, operation: Operation): Promise<{ size: number; sha256: string }> {
  const handle = await upgradeNative.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const hash = createHash('sha256');
    const buffer = new Uint8Array(65_536);
    let size = 0;
    for (;;) {
      checkOperation(operation);
      const read = await handle.read(buffer, 0, buffer.length, size);
      if (read.bytesRead === 0) break;
      hash.update(buffer.subarray(0, read.bytesRead));
      size += read.bytesRead;
    }
    return { size, sha256: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}
/** Re-reads the copy in the volume: every directory, mode, size and digest. */
async function observe(path: string, relative: string, walk: Walk): Promise<void> {
  const info = await stat(path);
  unsafe(info && !info.isSymbolicLink() && (info.isDirectory() || info.isFile()));
  unsafe(info.uid === BigInt(process.getuid!()) && info.gid === BigInt(process.getgid!()));
  if (info.isFile()) {
    charge(walk, { path: relative, kind: 'file', mode: modeOf(info), ...(await hashFile(path, walk.operation)) });
    return;
  }
  charge(walk, { path: relative, kind: 'directory', mode: modeOf(info), size: 0, sha256: null });
  for (const name of await names(path, LIMITS.entries)) await observe(join(path, name), `${relative}/${name}`, walk);
}
const manifest = (entries: readonly Entry[]) =>
  entries
    .map((entry) => canonical({ ...entry }))
    .sort()
    .join('\n');
async function removeCopy(home: string): Promise<void> {
  for (const name of HOME_ENTRIES) if (await stat(join(home, name))) await removeOwned(join(home, name));
}
export interface MoveInput {
  /** The installation home inside the volume, at the path the services use. */
  readonly home: string;
  /** Read-only view of the pre-volume host folder. */
  readonly hostHome: string;
  readonly operationId: string;
  /** Compose project (`beetle-<instance>`); its services must be stopped before any byte is read. */
  readonly project: string;
  /** Builds the installed request once the copy is in place (setup values must still match). */
  readonly request: () => Promise<ProvisionRequest>;
  readonly context: ProvisionContext;
  /** Test seam for the copied installation's offline blockers; production reads them cold. */
  readonly inspect?: (input: MoveInput) => Promise<{ installationId: string; items: string[] }>;
}
export interface MoveResult {
  readonly installationId: string | null;
  readonly status: 'moved';
  readonly operationId: string;
  readonly entries: number;
  readonly bytes: number;
}
async function sourceEntries(hostHome: string): Promise<string[]> {
  const found = await names(hostHome, 64);
  if (!found.includes('data') || !found.includes('bootstrap.sqlite')) throw new ProvisionError('invalid_input');
  unsafe(found.every((name) => HOME_ENTRIES.includes(name)));
  return found;
}
const live = (state: unknown) => state === 'running' || state === 'restarting' || state === 'paused';
/** Before copying: no service of this project but setup itself, and no engine container, is live. */
async function liveContainers(input: MoveInput): Promise<string[]> {
  const found: string[] = [];
  for (const [name, label] of [
    ['services', `com.docker.compose.project=${input.project}`],
    ['engine_containers', 'dev.beetle.installation'],
  ] as const) {
    const filter = encodeURIComponent(JSON.stringify({ label: [label] }));
    const { signal, deadline } = input.context;
    const reply = await input.context.docker.request({
      method: 'GET',
      path: `/v1.47/containers/json?all=1&filters=${filter}`,
      signal,
      deadline,
    });
    if (!reply.ok || reply.status !== 200 || !Array.isArray(reply.body) || reply.body.length > 4096)
      throw new ProvisionError('inspection');
    const items = reply.body as { State?: unknown; Labels?: Record<string, unknown> }[];
    if (items.some((item) => live(item?.State) && item.Labels?.['com.docker.compose.service'] !== 'setup'))
      found.push(name);
  }
  return found;
}
/** Named offline blockers of the copied installation, under both of its startup leases. */
async function blockers(input: MoveInput): Promise<{ installationId: string; items: string[] }> {
  const request = await input.request();
  // capture bounds one provisioning step to 30 s; the move as a whole keeps its long deadline.
  const c = capture(request, {
    ...input.context,
    deadline: Math.min(input.context.deadline, performance.now() + 30_000),
  });
  const installed = await readInstalled(c);
  const leases = acquireLeases(c, installed.receipt);
  try {
    const agent = installed.evaluation.selection.selected['agent.json'] as {
      installation?: { expectedDaemonId?: unknown };
    };
    const schemas = inspectSchemas(c, installed.receipt, leases.journalAuthority);
    const docker = await dockerBlockers(
      c,
      installed.receipt.installationId,
      String(agent.installation?.expectedDaemonId),
    );
    return { installationId: installed.receipt.installationId, items: [...docker, ...schemas.blockers] };
  } finally {
    leases.close();
  }
}
/** Copies the source entries into the volume, then re-reads the copy and compares manifests. */
async function copyVerified(input: MoveInput, sources: readonly string[], operation: Operation): Promise<Walk> {
  const copied: Walk = { entries: [], bytes: 0, operation };
  for (const name of sources) await copyEntry(join(input.hostHome, name), join(input.home, name), name, copied);
  await syncDirectory(input.home);
  const seen: Walk = { entries: [], bytes: 0, operation };
  for (const name of sources) await observe(join(input.home, name), name, seen);
  if (manifest(seen.entries) !== manifest(copied.entries)) throw new ProvisionError('recovery_required');
  return seen;
}
/**
 * Decision 037: copies a stopped pre-volume installation into the volume once. The host
 * folder is only read; it stays as the operator's backup. Resumable with the same ID.
 */
export async function moveInstallationData(input: MoveInput): Promise<MoveResult> {
  const { home, operationId } = input;
  const operation = { signal: input.context.signal, deadline: input.context.deadline };
  const existing = await readMoveRecord(home);
  if (existing && existing.operationId !== operationId) throw new ProvisionError('conflict');
  if (existing?.state === 'moved') return done(null, existing);
  if (existing) await removeCopy(home);
  else unsafe((await names(home, 8)).length === 0);
  const sources = await sourceEntries(input.hostHome);
  const running = await liveContainers(input);
  if (running.length) throw new MoveBlockedError(running);
  await writeRecord(home, { operationId, state: 'copying', entries: 0, bytes: 0, manifestDigest: null });
  const seen = await copyVerified(input, sources, operation);
  const found = await (input.inspect ?? blockers)(input);
  const digest = createHash('sha256').update(manifest(seen.entries)).digest('hex');
  const totals = { entries: seen.entries.length, bytes: seen.bytes, manifestDigest: digest };
  if (found.items.length) {
    await removeCopy(home);
    await writeRecord(home, { operationId, state: 'blocked', ...totals });
    throw new MoveBlockedError(found.items);
  }
  await writeRecord(home, { operationId, state: 'moved', ...totals });
  return done(found.installationId, (await readMoveRecord(home))!);
}
function done(installationId: string | null, record: MoveRecord): MoveResult {
  const { operationId, entries, bytes } = record;
  return Object.freeze({ installationId, status: 'moved', operationId, entries, bytes });
}
