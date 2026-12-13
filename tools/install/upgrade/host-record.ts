import { join } from 'node:path';
import {
  encodeUpgradeHostRecord,
  readUpgradeHostRecord,
  UPGRADE_HOST_RECORD_FILE,
  UpgradeHostRecordError,
} from '../../../app/src/bootstrap/upgrade-host-record.js';
import type { UpgradeHostRecord } from '../../../app/src/bootstrap/upgrade-host-record.js';
import { ProvisionError } from '../types.js';
import { paths } from '../src/configuration.js';
import { writePrivate } from './files.js';
import { operationDirectory, readUpgradeReceipt } from './receipt.js';
import type { UpgradeReceipt } from './receipt.js';

type Recorded = Pick<UpgradeReceipt, 'operationId' | 'from' | 'to' | 'history'>;
export interface HostOutcome {
  readonly state: UpgradeHostRecord['state'];
  readonly health?: UpgradeHostRecord['health'];
  readonly cause?: UpgradeHostRecord['cause'];
  readonly failedStep?: UpgradeHostRecord['failedStep'];
}
export const backupPath = (directory: string, operationId: string): string =>
  join(operationDirectory(directory, operationId), 'backup');
/**
 * Writes the host record the backend reports in its upgrade status
 * (`app/src/bootstrap/upgrade-host-record.ts`) into the root it will serve, with the services
 * stopped. Idempotent: a rerun of the same step writes the same state again.
 */
export async function writeHostRecord(
  root: string,
  directory: string,
  receipt: Recorded,
  outcome: HostOutcome,
): Promise<void> {
  const record: UpgradeHostRecord = {
    operationId: receipt.operationId,
    state: outcome.state,
    from: receipt.from.release ?? null,
    to: receipt.to.release ?? null,
    backupPath: backupPath(directory, receipt.operationId),
    health: outcome.health ?? null,
    cause: outcome.cause ?? null,
    failedStep: outcome.failedStep ?? null,
    history: [...(receipt.history ?? [])],
    recordedAt: new Date().toISOString(),
  };
  await writePrivate(join(paths(root).backendData, UPGRADE_HOST_RECORD_FILE), encodeUpgradeHostRecord(record));
}
/** The record in `root` when it describes this operation, else null. */
export async function readHostRecord(root: string, operationId: string): Promise<UpgradeHostRecord | null> {
  const record = await readUpgradeHostRecord(paths(root).backendData);
  return record?.operationId === operationId ? record : null;
}
/** A record or receipt in a format this release cannot read: a later release wrote it. */
const unreadable = (error: unknown): boolean =>
  error instanceof UpgradeHostRecordError || (error instanceof ProvisionError && error.code === 'recovery_required');
/**
 * The last operation: the receipt in place, else the archived receipt of the rollback that the
 * host record in `root` names (a rollback archives its receipt after writing that record into
 * the restored root). A record or archived copy this release cannot read counts as none: that
 * operation has finished either way, so nothing waits on it.
 */
export async function readLastUpgrade(directory: string, root: string): Promise<UpgradeReceipt | undefined> {
  const open = await readUpgradeReceipt(directory);
  if (open) return open;
  try {
    const record = await readUpgradeHostRecord(paths(root).backendData);
    if (record?.state !== 'rolled_back') return undefined;
    const archived = await readUpgradeReceipt(operationDirectory(directory, record.operationId));
    return archived?.phase === 'rolled_back' && archived.operationId === record.operationId ? archived : undefined;
  } catch (error) {
    if (unreadable(error)) return undefined;
    throw error;
  }
}
