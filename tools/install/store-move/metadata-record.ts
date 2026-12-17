import { join } from 'node:path';
import { validatePrimitive } from '@beetle/contracts';
import { captureStoreBinding } from '../../../app/src/bootstrap/store-binding.js';
import type { MetadataStoreBinding } from '../../../app/src/bootstrap/metadata-store.js';
import { ProvisionError } from '../types.js';
import { privateDirectory, readPrivate, writePrivate } from '../upgrade/files.js';

const RECORD_BYTES = 16_384;
const RECORD_NAME = 'metadata.json';

/**
 * `<home>/store-move/metadata.json`: the latest metadata move (plan P6). `copying` until the
 * target holds a verified copy, `switching` once it does (its counts and digest recorded) and
 * until the selector names the new store, then `switched`. `failed` is a refusal or a copy that
 * did not verify: the target was rolled back and the binding left as it was.
 */
export interface MetadataMoveRecord {
  readonly version: 1;
  readonly operationId: string;
  readonly to: 'external' | 'local';
  readonly state: 'copying' | 'switching' | 'switched' | 'failed';
  /** The Postgres side: the target binding (`external`) or the recorded source (`local`). */
  readonly binding: MetadataStoreBinding;
  readonly tables: number;
  readonly rows: number;
  /** SHA-256 over the per-table digests and identity marks; null until verified. */
  readonly digest: string | null;
  readonly updatedAt: string;
}
export const metadataRecordPath = (directory: string) => join(directory, RECORD_NAME);

function valid(condition: unknown): asserts condition {
  if (!condition) throw new ProvisionError('recovery_required');
}
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

export function captureMetadataRecord(value: unknown): MetadataMoveRecord {
  const record = value as MetadataMoveRecord | null;
  valid(record !== null && typeof record === 'object' && record.version === 1);
  valid(validatePrimitive('uuid', record.operationId).ok && ['external', 'local'].includes(record.to));
  valid(['copying', 'switching', 'switched', 'failed'].includes(record.state));
  valid(count(record.tables) && count(record.rows));
  const verified = record.state === 'switching' || record.state === 'switched';
  valid(verified ? typeof record.digest === 'string' && /^[a-f0-9]{64}$/.test(record.digest) : record.digest === null);
  try {
    captureStoreBinding({ metadata: record.binding }, record.binding?.installationId);
  } catch (cause) {
    throw new ProvisionError('recovery_required', { cause });
  }
  return record;
}

export async function readMetadataMoveRecord(directory: string): Promise<MetadataMoveRecord | undefined> {
  const bytes = await readPrivate(metadataRecordPath(directory), RECORD_BYTES);
  if (!bytes) return undefined;
  try {
    return captureMetadataRecord(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch (cause) {
    if (cause instanceof ProvisionError) throw cause;
    throw new ProvisionError('recovery_required', { cause });
  }
}

export async function writeMetadataMoveRecord(
  directory: string,
  record: Omit<MetadataMoveRecord, 'version' | 'updatedAt'>,
): Promise<MetadataMoveRecord> {
  await privateDirectory(directory, true);
  const value: MetadataMoveRecord = { version: 1, ...record, updatedAt: new Date().toISOString() };
  await writePrivate(metadataRecordPath(directory), Buffer.from(JSON.stringify(value)));
  return value;
}

/** Setup refuses every other command while a metadata move has neither switched nor failed. */
export async function assertMetadataMoveSettled(directory: string): Promise<void> {
  const record = await readMetadataMoveRecord(directory);
  if (record && (record.state === 'copying' || record.state === 'switching'))
    throw new ProvisionError('store_move_required');
}
