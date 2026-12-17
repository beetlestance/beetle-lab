import { link } from 'node:fs/promises';
import { join } from 'node:path';
import { ProvisionError } from '../types.js';
import { stat, syncDirectory, upgradeNative } from '../upgrade/files.js';

/**
 * The local files of a metadata move (plan P6), all in `data/backend`. To SQLite the copy is
 * built under a staged name and linked into place at the switch, never over an existing file.
 * To Postgres the SQLite source is kept, renamed with its sidecars after the switch so no cold
 * reader (capacity, upgrade) mistakes it for the bound metadata; the operator removes it.
 */
export const metadataPath = (backendData: string) => join(backendData, 'metadata.sqlite');
export const stagedPath = (backendData: string, operationId: string) =>
  join(backendData, `metadata.sqlite.move-${operationId}`);
export const keptPath = (backendData: string, operationId: string) =>
  join(backendData, `metadata.sqlite.moved-${operationId}`);
const SIDECARS = ['', '-wal', '-shm', '-journal'] as const;

/** After the switch to Postgres: the SQLite file and its sidecars under the moved name. */
export async function keepSource(backendData: string, operationId: string): Promise<void> {
  for (const suffix of SIDECARS) {
    const from = metadataPath(backendData) + suffix;
    const to = keptPath(backendData, operationId) + suffix;
    if (!(await stat(from))) continue;
    if (await stat(to)) throw new ProvisionError('conflict');
    await upgradeNative.rename(from, to);
  }
  await syncDirectory(backendData);
}

/** A move to SQLite needs no metadata file in place: an earlier move kept its source renamed. */
export async function assertNoLocalMetadata(backendData: string): Promise<void> {
  for (const suffix of SIDECARS)
    if (await stat(metadataPath(backendData) + suffix)) throw new ProvisionError('conflict');
}

export async function removeStaged(backendData: string, operationId: string): Promise<void> {
  for (const suffix of SIDECARS) await upgradeNative.rm(stagedPath(backendData, operationId) + suffix, { force: true });
}

/** The verified copy becomes `metadata.sqlite` (owner-only); a rerun after the link skips it. */
export async function placeStaged(backendData: string, operationId: string): Promise<void> {
  const staged = stagedPath(backendData, operationId);
  const [copy, placed] = [await stat(staged), await stat(metadataPath(backendData))];
  if (!copy) {
    if (placed) return;
    throw new ProvisionError('recovery_required');
  }
  await upgradeNative.chmod(staged, 0o600);
  try {
    // A rerun after the link and before the unlink finds the same file under both names.
    if (!placed || placed.ino !== copy.ino) await link(staged, metadataPath(backendData));
  } catch (cause) {
    throw new ProvisionError(cause instanceof Error && 'code' in cause && cause.code === 'EEXIST' ? 'conflict' : 'io', {
      cause,
    });
  }
  await upgradeNative.unlink(staged);
  await syncDirectory(backendData);
}
