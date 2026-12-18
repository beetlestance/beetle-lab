import {
  liveMetricArchivePrefixMatches,
  captureLiveMetricSubset,
  liveMetricScopeMatches,
  validateApi,
} from '../api/index.js';
import type { LiveMetricArchivePrefix, LiveMetricScope, LiveMetricSubset } from '../api/index.js';
import { encodeCanonicalJson } from '../json.js';
import type { ArchiveLane } from './types.js';

/** How long the agent serves a stopped archive after the stop (decision 073). */
export const STOPPED_HOLD_MS = 15 * 60 * 1000;
/** The most a hold document can weigh; three file names and the approved metric subset. */
export const STOPPED_HOLD_BYTES = 32768;
/** The most one range read returns. */
export const STOPPED_RANGE_BYTES = 1_048_576;

/** One extent the agent holds, with the native facts it saw when it froze the stop. */
export interface StoppedHoldFile {
  readonly lane: ArchiveLane;
  readonly relativePath: string;
  readonly bytes: number;
  readonly device: string;
  readonly inode: string;
  readonly size: string;
  readonly modifiedNs: string;
  readonly changedNs: string;
}
export interface StoppedHoldRoot {
  readonly directory: string;
  readonly uid: number;
  readonly device: string;
  readonly inode: string;
}
interface HoldBase {
  readonly version: 1;
  readonly scope: LiveMetricScope;
  readonly heldAtMs: number;
  readonly expiresAtMs: number;
}
/** An eligible stop whose checkpoint slots or files gave nothing usable. */
export interface MissingStoppedHold extends HoldBase {
  readonly status: 'missing';
}
export interface HeldStoppedHold extends HoldBase {
  readonly status: 'held';
  readonly producerEpoch: string;
  readonly subset: LiveMetricSubset;
  readonly prefix: LiveMetricArchivePrefix;
  readonly root: StoppedHoldRoot;
  readonly files: readonly StoppedHoldFile[];
}
export type StoppedHold = MissingStoppedHold | HeldStoppedHold;

const rejected = () => new Error('Stopped hold rejected');
function record(input: unknown, names: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw rejected();
  const keys = Object.keys(input);
  if (keys.length !== names.length || names.some((name) => !Object.hasOwn(input, name))) throw rejected();
  return input as Record<string, unknown>;
}
const uint = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value);
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const signed = (value: unknown): value is string => typeof value === 'string' && /^(0|-?[1-9][0-9]{0,31})$/.test(value);

function capturedFile(input: unknown): StoppedHoldFile {
  const file = record(input, ['lane', 'relativePath', 'bytes', 'device', 'inode', 'size', 'modifiedNs', 'changedNs']);
  if (
    !['data', 'index', 'target'].includes(file.lane as string) ||
    typeof file.relativePath !== 'string' ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(file.relativePath) ||
    !integer(file.bytes) ||
    !uint(file.device) ||
    !uint(file.inode) ||
    !uint(file.size) ||
    !signed(file.modifiedNs) ||
    !signed(file.changedNs)
  )
    throw rejected();
  return file as unknown as StoppedHoldFile;
}
function capturedRoot(input: unknown): StoppedHoldRoot {
  const root = record(input, ['directory', 'uid', 'device', 'inode']);
  if (
    typeof root.directory !== 'string' ||
    !root.directory.startsWith('/') ||
    root.directory.length > 4096 ||
    !integer(root.uid) ||
    !uint(root.device) ||
    !uint(root.inode)
  )
    throw rejected();
  return root as unknown as StoppedHoldRoot;
}
function capturedHeld(
  value: Record<string, unknown>,
  base: { scope: LiveMetricScope; heldAtMs: number; expiresAtMs: number },
): HeldStoppedHold {
  const { scope } = base;
  const held = record(value, [
    'version',
    'scope',
    'heldAtMs',
    'expiresAtMs',
    'producerEpoch',
    'subset',
    'prefix',
    'root',
    'files',
  ]);
  const epoch = validateApi('Uuid', held.producerEpoch);
  const prefix = validateApi('LiveMetricArchivePrefix', held.prefix);
  if (!epoch.ok || !prefix.ok || !liveMetricArchivePrefixMatches(prefix.value, scope) || !Array.isArray(held.files))
    throw rejected();
  const files = held.files.map(capturedFile);
  const expected = prefix.value.target ? 3 : 2;
  if (files.length !== expected || new Set(files.map((file) => file.lane)).size !== expected) throw rejected();
  return {
    version: 1,
    status: 'held',
    ...base,
    producerEpoch: epoch.value,
    subset: captureLiveMetricSubset(held.subset),
    prefix: prefix.value,
    root: capturedRoot(held.root),
    files,
  };
}
function capturedBase(input: unknown, expected: LiveMetricScope | undefined) {
  const base = record(input, ['version', 'status', 'scope', 'heldAtMs', 'expiresAtMs']);
  const scope = validateApi('LiveMetricScope', base.scope);
  const times = integer(base.heldAtMs) && integer(base.expiresAtMs) && base.expiresAtMs > base.heldAtMs;
  if (base.version !== 1 || !scope.ok || !times || (expected && !liveMetricScopeMatches(scope.value, expected)))
    throw rejected();
  return { scope: scope.value, heldAtMs: base.heldAtMs as number, expiresAtMs: base.expiresAtMs as number };
}
/** Validates a hold document of unknown origin. Bounded and free of native IO. */
export function captureStoppedHold(input: unknown, expected?: LiveMetricScope): StoppedHold {
  try {
    const value = JSON.parse(encodeCanonicalJson(input, STOPPED_HOLD_BYTES)) as Record<string, unknown>;
    if (value.status === 'missing') return { version: 1, status: 'missing', ...capturedBase(value, expected) };
    if (value.status !== 'held') throw rejected();
    const { status, ...rest } = value;
    const base = capturedBase({ ...pick(value), status }, expected);
    return capturedHeld(rest, base);
  } catch {
    throw rejected();
  }
}
const pick = (value: Record<string, unknown>) => ({
  version: value.version,
  scope: value.scope,
  heldAtMs: value.heldAtMs,
  expiresAtMs: value.expiresAtMs,
});
export function encodeStoppedHold(hold: StoppedHold, expected?: LiveMetricScope): string {
  return encodeCanonicalJson(captureStoppedHold(hold, expected), STOPPED_HOLD_BYTES);
}
