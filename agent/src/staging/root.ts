import type { InstalledNamespaceAnchor, NamespaceMarker } from '../staging-namespace/index.js';
import type { NativeDirectoryFact } from '../cleanup-control/index.js';
import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import { isAbsolute, normalize, dirname } from 'node:path';
import { encodeJson, validatePrimitive } from '@beetle/contracts';
import { validSubpath } from '../backends/docker/index.js';
import type { DockerReply, StagingVolume } from '../backends/docker/index.js';
import { Boundary, snapshot } from './bounds.js';
import { verifyAgentIdentity } from './agent-identity.js';
import { StagingError } from './types.js';
import type { InstallationConfiguration, StagingResult, VerifyInput, VerifiedRoot } from './types.js';

export interface RootIdentity {
  readonly configuration: InstallationConfiguration;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mode: bigint;
  readonly uid: number;
  readonly gid: number;
  /** The local volume behind the root when it is a volume mount (decision 037); absent for a bind. */
  readonly volume?: StagingVolume;
}
export type { VerifiedRoot } from './types.js';
const roots = new WeakMap<VerifiedRoot, RootIdentity>();
/**
 * The durable anchor recorded in the journal, plus what this start observed: the marker's
 * live file facts and the root facts recorded with the namespace. Physical checks use the
 * live facts; durable records keep the recorded identity.
 */
export interface BoundNamespace {
  readonly anchor: InstalledNamespaceAnchor;
  readonly marker: NamespaceMarker;
  readonly recordedRoot: NativeDirectoryFact;
}
const namespaces = new WeakMap<VerifiedRoot, BoundNamespace>();
function boundNamespace(root: VerifiedRoot): BoundNamespace {
  const bound = namespaces.get(root);
  if (!bound) throw new StagingError('installation');
  return bound;
}
export function boundRootNamespace(root: VerifiedRoot): InstalledNamespaceAnchor {
  return boundNamespace(root).anchor;
}
/** Bound verified installation authority, never caller-provided daemon metadata. */
export function verifiedDaemonIdentity(root: VerifiedRoot): string {
  boundRootNamespace(root);
  return rootIdentity(root).configuration.expectedDaemonId;
}
/**
 * Exact verified installation facts for retirement; exposes no mutable configuration.
 * `native` and `marker` are this start's live facts for opening and deleting files;
 * `recordedNative` is the root as recorded with the namespace, for durable records.
 */
export function retirementRoot(root: VerifiedRoot) {
  const namespace = boundNamespace(root);
  const value = rootIdentity(root);
  return Object.freeze({
    namespaceIdentity: namespace.anchor.namespaceIdentity,
    installationId: value.configuration.installationId,
    directory: value.configuration.stagingRoot,
    native: Object.freeze({
      dev: value.dev.toString(),
      ino: value.ino.toString(),
      uid: String(value.uid),
      gid: String(value.gid),
      mode: value.mode.toString(),
    }),
    marker: Object.freeze({ ...namespace.marker }),
    recordedNative: Object.freeze({ ...namespace.recordedRoot }),
  });
}
export function rememberRootNamespace(root: VerifiedRoot, bound: BoundNamespace): void {
  rootIdentity(root);
  const existing = namespaces.get(root);
  if (existing && existing.anchor.namespaceIdentity !== bound.anchor.namespaceIdentity)
    throw new StagingError('installation');
  namespaces.set(
    root,
    Object.freeze({
      anchor: bound.anchor,
      marker: Object.freeze({ ...bound.marker }),
      recordedRoot: Object.freeze({ ...bound.recordedRoot }),
    }),
  );
}
/** Where engine staging folders mount from: the verified volume, or undefined for a bind root. */
export function stagingVolume(root: VerifiedRoot): StagingVolume | undefined {
  return rootIdentity(root).volume;
}
export function rootIdentity(root: VerifiedRoot): RootIdentity {
  const data = roots.get(root);
  if (!data) throw new StagingError('installation');
  return data;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StagingError('installation');
  return value as Record<string, unknown>;
}
function body(reply: DockerReply): Record<string, unknown> {
  if (!reply.ok || reply.status !== 200) throw new StagingError('installation');
  return record(JSON.parse(encodeJson(reply.body, 1_048_576)));
}
function configuration(input: InstallationConfiguration): InstallationConfiguration {
  const value = snapshot(input, 4096);
  if (!validatePrimitive('uuid', value.installationId).ok || !/^[1-9][0-9]{0,8}:[1-9][0-9]{0,8}$/u.test(value.user))
    throw new StagingError('installation');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(value.agentContainer)) throw new StagingError('installation');
  if (!/^sha256:[a-f0-9]{64}$/u.test(value.agentImageId) || !/^[A-Za-z0-9:._-]{1,128}$/u.test(value.expectedDaemonId))
    throw new StagingError('installation');
  const root = value.stagingRoot;
  if (!validPath(root)) throw new StagingError('installation');
  return value;
}
function validPath(root: string): boolean {
  return (
    isAbsolute(root) &&
    root !== '/' &&
    normalize(root) === root &&
    root.length <= 512 &&
    !Array.from(root).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}
function inspectAgent(raw: Record<string, unknown>, config: InstallationConfiguration): StagingVolume | undefined {
  const state = record(raw.State);
  const exactId = /^[a-f0-9]{64}$/u.test(config.agentContainer);
  if (
    (exactId ? raw.Id !== config.agentContainer : raw.Name !== `/${config.agentContainer}`) ||
    raw.Image !== config.agentImageId
  )
    throw new StagingError('installation');
  verifyAgentIdentity(raw, config);
  if (state.Running !== true || state.Paused !== false || state.Restarting !== false || state.Dead !== false)
    throw new StagingError('installation');
  const mount = inspectMounts(raw.Mounts, config.stagingRoot);
  if (mount.Type === 'bind') return checkBind(mount, config.stagingRoot);
  return checkVolume(mount, record(raw.HostConfig).Mounts, config.stagingRoot);
}
function inspectMounts(raw: unknown, root: string): Record<string, unknown> {
  if (!Array.isArray(raw) || raw.length > 128) throw new StagingError('installation');
  const exact: Record<string, unknown>[] = [];
  for (const item of raw) {
    const mount = record(item);
    const destination = mount.Destination;
    checkDestination(destination);
    if (destination === root) exact.push(mount);
    else checkOverlap(mount, root);
  }
  if (exact.length !== 1) throw new StagingError('installation');
  return exact[0]!;
}
function checkDestination(destination: unknown): asserts destination is string {
  if (typeof destination !== 'string' || !isAbsolute(destination) || normalize(destination) !== destination)
    throw new StagingError('installation');
}
function checkOverlap(mount: Record<string, unknown>, root: string): void {
  const paths = [mount.Destination, mount.Source].filter((path): path is string => typeof path === 'string');
  if (paths.some((path) => path === root || path.startsWith(`${root}/`) || root.startsWith(`${path}/`)))
    throw new StagingError('installation');
}
function checkBind(mount: Record<string, unknown>, root: string): undefined {
  if (mount.Source !== root || mount.RW !== true || mount.Propagation !== 'rprivate')
    throw new StagingError('installation');
  return undefined;
}
const volumeName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u;
/**
 * A volume root must be a read-write local volume whose requested mount names the same volume
 * and a subpath; engine folders then mount as subpaths beneath it (decision 037).
 */
function checkVolume(mount: Record<string, unknown>, requested: unknown, root: string): StagingVolume {
  const name = mount.Name;
  const local = mount.Type === 'volume' && mount.Driver === 'local' && mount.RW === true;
  if (!local || typeof name !== 'string' || !volumeName.test(name)) throw new StagingError('installation');
  const subpath = requestedSubpath(requested, root, name);
  if (!validSubpath(subpath)) throw new StagingError('installation');
  return Object.freeze({ name, subpath });
}
/** The single writable requested volume mount at the root, naming the inspected volume. */
function requestedSubpath(requested: unknown, root: string, name: string): unknown {
  if (!Array.isArray(requested) || requested.length > 128) throw new StagingError('installation');
  const matches = requested.map(record).filter((item) => item.Target === root);
  const entry = matches[0];
  if (matches.length !== 1 || entry?.Type !== 'volume' || entry.Source !== name || entry.ReadOnly === true)
    throw new StagingError('installation');
  return entry.VolumeOptions === undefined ? undefined : record(entry.VolumeOptions).Subpath;
}
export async function checkRoot(identity: RootIdentity, boundary: Boundary): Promise<void> {
  const root = identity.configuration.stagingRoot;
  const stat = await boundary.wait(() => lstat(root, { bigint: true }));
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.dev !== identity.dev ||
    stat.ino !== identity.ino ||
    stat.uid !== BigInt(identity.uid) ||
    stat.gid !== BigInt(identity.gid) ||
    stat.mode !== identity.mode ||
    (stat.mode & 0o022n) !== 0n
  )
    throw new StagingError('installation');
  if ((await boundary.wait(() => realpath(root))) !== root) throw new StagingError('installation');
}
async function localRoot(config: InstallationConfiguration, boundary: Boundary): Promise<RootIdentity> {
  const [uid, gid] = config.user.split(':').map(Number);
  if (uid !== process.getuid?.() || gid !== process.getgid?.()) throw new StagingError('installation');
  let path = config.stagingRoot;
  while (true) {
    const stat = await boundary.wait(() => lstat(path));
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new StagingError('installation');
    if (path === '/') break;
    path = dirname(path);
  }
  const stat = await boundary.wait(() => lstat(config.stagingRoot, { bigint: true }));
  const identity = Object.freeze({
    configuration: config,
    dev: stat.dev,
    ino: stat.ino,
    mode: stat.mode,
    uid: uid!,
    gid: gid!,
  });
  await checkRoot(identity, boundary);
  await boundary.wait(() => access(config.stagingRoot, constants.W_OK | constants.X_OK));
  return identity;
}
/** Evidence is read-only installation verification, not cross-container visibility qualification. */
export async function verifyInstallation(input: VerifyInput): Promise<StagingResult<VerifiedRoot>> {
  let boundary: Boundary | undefined;
  try {
    const config = configuration(input.configuration);
    boundary = new Boundary(input.operation);
    const operation = { deadline: input.operation.deadline, signal: boundary.signal };
    const info = body(
      await boundary.wait(() => input.transport.request({ ...operation, method: 'GET', path: '/v1.47/info' })),
    );
    if (info.OSType !== 'linux' || info.ID !== config.expectedDaemonId) throw new StagingError('installation');
    const inspect = body(
      await boundary.wait(() =>
        input.transport.request({
          ...operation,
          method: 'GET',
          path: `/v1.47/containers/${encodeURIComponent(config.agentContainer)}/json`,
        }),
      ),
    );
    const volume = inspectAgent(inspect, config);
    const local = await localRoot(config, boundary);
    const identity = volume ? Object.freeze({ ...local, volume }) : local;
    boundary.check();
    const root = Object.freeze({}) as VerifiedRoot;
    roots.set(root, identity);
    return { ok: true, value: root };
  } catch (error) {
    return { ok: false, reason: error instanceof StagingError ? error.reason : 'installation' };
  } finally {
    boundary?.dispose();
  }
}
