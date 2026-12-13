import { join } from 'node:path';
import { validatePrimitive } from '@beetle/contracts';
import { captureStoreBinding } from '../../../app/src/bootstrap/store-binding.js';
import type { ArtefactStoreBinding } from '../../../app/src/bootstrap/store-binding.js';
import { ARTEFACT_MOVE_FACT_NAME, artefactMove } from '../../../app/src/bootstrap/output-runtime/move-fact.js';
import type { ArtefactCursor } from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import { ProvisionError } from '../types.js';
import { privateDirectory, readPrivate, stat, syncDirectory, upgradeNative, writePrivate } from '../upgrade/files.js';

const RECORD_BYTES = 65_536;
const FACT_BYTES = 1024;
const RECORD_NAME = 'artefacts.json';

/** The backend fact (decision 049): `movedAt` is null exactly while copying. */
export interface ArtefactMoveFactValue {
  readonly version: 1;
  readonly operationId: string;
  readonly state: 'copying' | 'switched';
  readonly to: 'local' | 's3';
  readonly movedAt: string | null;
}
/**
 * `<home>/store-move/artefacts.json`: the latest artefact move. `copying` holds a checkpoint of
 * verified pages; `switching` has fixed `movedAt` before the selector rename; `failed` is a
 * verification failure before the switch, which left the binding and the previous fact as they were.
 */
export interface StoreMoveRecord {
  readonly version: 1;
  readonly operationId: string;
  readonly to: 'external' | 'local';
  readonly state: 'copying' | 'switching' | 'switched' | 'failed';
  /** The S3 side: the target binding (`external`) or the source binding (`local`). */
  readonly binding: ArtefactStoreBinding;
  /** The fact that stood before this move; restored when the move fails before its switch. */
  readonly previous: ArtefactMoveFactValue | null;
  /** The next page to copy; null once every page is verified. */
  readonly cursor: ArtefactCursor | null;
  readonly artefacts: number;
  readonly bytes: number;
  /** Latest `Last-Modified` of a copy the S3 move proof must accept, epoch milliseconds. */
  readonly lastModified: number | null;
  readonly movedAt: string | null;
  readonly updatedAt: string;
}
export const recordPath = (directory: string) => join(directory, RECORD_NAME);
export const factPath = (backendData: string) => join(backendData, ARTEFACT_MOVE_FACT_NAME);

function valid(condition: unknown): asserts condition {
  if (!condition) throw new ProvisionError('recovery_required');
}
const counts = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
function validCursor(value: unknown): boolean {
  if (value === null) return true;
  const cursor = value as ArtefactCursor;
  return (
    (cursor?.lane === 'runs' || cursor?.lane === 'exports') &&
    (cursor.after === null || validatePrimitive('uuid', cursor.after).ok)
  );
}
function validFact(value: unknown): value is ArtefactMoveFactValue | null {
  if (value === null) return true;
  try {
    artefactMove(value);
    return true;
  } catch {
    return false;
  }
}
function validScalars(record: StoreMoveRecord): boolean {
  return (
    validatePrimitive('uuid', record.operationId).ok &&
    ['external', 'local'].includes(record.to) &&
    ['copying', 'switching', 'switched', 'failed'].includes(record.state) &&
    counts(record.artefacts) &&
    counts(record.bytes) &&
    (record.lastModified === null || counts(record.lastModified)) &&
    (record.movedAt === null) === (record.state === 'copying' || record.state === 'failed')
  );
}
/** Strict: anything else in the record is `recovery_required`. */
export function captureRecord(value: unknown): StoreMoveRecord {
  const record = value as StoreMoveRecord | null;
  valid(record !== null && typeof record === 'object' && record.version === 1);
  valid(validScalars(record) && validCursor(record.cursor) && validFact(record.previous));
  try {
    captureStoreBinding({ artefacts: record.binding }, record.binding?.installationId);
  } catch (cause) {
    throw new ProvisionError('recovery_required', { cause });
  }
  return record;
}
export async function readStoreMoveRecord(directory: string): Promise<StoreMoveRecord | undefined> {
  const bytes = await readPrivate(recordPath(directory), RECORD_BYTES);
  if (!bytes) return undefined;
  try {
    return captureRecord(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch (cause) {
    if (cause instanceof ProvisionError) throw cause;
    throw new ProvisionError('recovery_required', { cause });
  }
}
export async function writeStoreMoveRecord(
  directory: string,
  record: Omit<StoreMoveRecord, 'version' | 'updatedAt'>,
): Promise<StoreMoveRecord> {
  await privateDirectory(directory, true);
  const value: StoreMoveRecord = { version: 1, ...record, updatedAt: new Date().toISOString() };
  await writePrivate(recordPath(directory), Buffer.from(JSON.stringify(value)));
  return value;
}
/** The fact a record projects: copying until switched; a failed move restores the one before it. */
export function factFor(record: StoreMoveRecord): ArtefactMoveFactValue | null {
  if (record.state === 'failed') return record.previous;
  const switched = record.state === 'switched';
  return {
    version: 1,
    operationId: record.operationId,
    state: switched ? 'switched' : 'copying',
    to: record.to === 'external' ? 's3' : 'local',
    movedAt: switched ? record.movedAt : null,
  };
}
/** The fact as it stands, strictly; absent is null. */
export async function readFact(backendData: string): Promise<ArtefactMoveFactValue | null> {
  const bytes = await readPrivate(factPath(backendData), FACT_BYTES);
  if (!bytes) return null;
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    artefactMove(value);
    return value as ArtefactMoveFactValue;
  } catch (cause) {
    throw new ProvisionError('recovery_required', { cause });
  }
}
/** Writes the fact when its bytes differ; null removes it. Owned by this (runtime) identity, 0600. */
export async function writeFact(backendData: string, fact: ArtefactMoveFactValue | null): Promise<void> {
  const path = factPath(backendData);
  if (fact === null) {
    if (!(await stat(path))) return;
    await upgradeNative.unlink(path);
    await syncDirectory(backendData);
    return;
  }
  const bytes = Buffer.from(JSON.stringify(fact));
  const existing = await readPrivate(path, FACT_BYTES);
  if (existing && Buffer.from(existing).equals(bytes)) return;
  await writePrivate(path, bytes);
}
/** Ordinary setup reprojects the record into `backend/artefact-move.json`; no record writes nothing. */
export async function projectArtefactMoveFact(directory: string, backendData: string): Promise<void> {
  const record = await readStoreMoveRecord(directory);
  if (record) await writeFact(backendData, factFor(record));
}
/** Setup refuses an installation whose artefact move has not switched or failed; the operator reruns it. */
export async function assertStoreMoveSettled(directory: string): Promise<void> {
  const record = await readStoreMoveRecord(directory);
  if (record && (record.state === 'copying' || record.state === 'switching'))
    throw new ProvisionError('store_move_required');
}
