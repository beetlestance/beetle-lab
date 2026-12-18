import { dirname, join } from 'node:path';
import { upgradeSpaceRequired } from '../../../app/src/domain/upgrade-checks/index.js';
import { InsufficientSpaceError, ProvisionError } from '../types.js';
import type { BackupLimits } from './backup.js';
import { absent, checkOperation, names, stat, unsafe, upgradeNative } from './files.js';
import type { Operation } from './files.js';

interface Tally {
  entries: number;
  bytes: number;
  readonly limits: BackupLimits;
  readonly operation: Operation;
}
function count(tally: Tally, bytes: number): void {
  tally.entries += 1;
  tally.bytes += bytes;
  if (tally.entries > tally.limits.maximumEntries || tally.bytes > tally.limits.maximumBytes)
    throw new ProvisionError('upgrade_blocked');
  checkOperation(tally.operation);
}
/** Sizes one tree as `backup.ts` would copy it: directories and regular files only. */
async function sizeTree(path: string, tally: Tally): Promise<void> {
  const info = await stat(path);
  if (!info) return;
  unsafe(!info.isSymbolicLink() && (info.isDirectory() || info.isFile()));
  if (info.isFile()) return count(tally, Number(info.size));
  count(tally, 0);
  for (const name of await names(path, tally.limits.maximumEntries)) await sizeTree(join(path, name), tally);
}
export interface SpaceInput {
  readonly root: string;
  readonly extras: readonly { readonly path: string }[];
  /** The private upgrade directory the copy is written under. */
  readonly directory: string;
  /** A resumed operation's earlier `backup` and `backup.partial`, which the copy replaces. */
  readonly reclaimable: readonly string[];
  readonly limits: BackupLimits;
  readonly operation: Operation;
}
/** Bytes of the sealed copy: the data root and the extra files, within the backup's own limits. */
export async function copyBytes(input: Pick<SpaceInput, 'root' | 'extras' | 'limits' | 'operation'>) {
  const tally: Tally = { entries: 0, bytes: 0, limits: input.limits, operation: input.operation };
  await sizeTree(input.root, tally);
  for (const extra of input.extras) await sizeTree(extra.path, tally);
  return tally.bytes;
}
/** The upgrade directory's volume; before the first operation creates it, its parent's. */
async function volume(directory: string) {
  try {
    return await upgradeNative.statfs(directory, { bigint: true });
  } catch (error) {
    if (!absent(error)) throw error;
    return upgradeNative.statfs(dirname(directory), { bigint: true });
  }
}
/**
 * Decision 071: before the receipt and the copy, the upgrade directory's volume must hold the copy
 * plus its margin (`upgradeSpaceRequired`). A resumed operation's partial copy counts as free,
 * since the copy removes it first. Refuses `upgrade_blocked insufficient_space`, writing nothing.
 */
export async function refuseInsufficientSpace(input: SpaceInput): Promise<void> {
  const needed = upgradeSpaceRequired(await copyBytes(input));
  const reclaimed: Tally = { entries: 0, bytes: 0, limits: input.limits, operation: input.operation };
  for (const path of input.reclaimable) await sizeTree(path, reclaimed);
  const space = await volume(input.directory);
  const available = space.bavail * space.bsize + BigInt(reclaimed.bytes);
  if (available < BigInt(needed)) throw new InsufficientSpaceError(needed, Number(available));
}
