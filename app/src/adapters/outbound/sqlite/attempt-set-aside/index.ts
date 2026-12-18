import type { RunSetAside, WorkspaceScope } from '@beetle/contracts/api';
import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';
import { storedTimestamp } from '../stored-values.js';
import { transaction } from '../transaction.js';
import { AttemptIntegrityError } from './refusal.js';
import type { SetAsideLane } from './refusal.js';
export { AttemptIntegrityError } from './refusal.js';
export type { SetAsideAttempt, SetAsideLane, SetAsideReason } from './refusal.js';

type LogWrite = (line: string) => void;
const REASONS: readonly string[] = [
  'event_history_mismatch',
  'copy_release_mismatch',
  'output_mismatch',
  'absence_mismatch',
  'charge_mismatch',
  'deletion_mismatch',
];
const LANES: readonly string[] = ['copy_release', 'retirement', 'reclaim', 'deletion', 'settlement'];
/** The operations whose refusal sets the attempt aside, and the lane each one belongs to. */
const OPERATION_LANES: Readonly<Record<string, SetAsideLane>> = {
  getOutputCopyReleaseRequest: 'copy_release',
  recordOutputCopyRelease: 'copy_release',
  getOutputRetirementRequest: 'retirement',
  recordOutputCleanupAck: 'retirement',
  getOutputCleanupAck: 'retirement',
  reclaimRetiredOutputs: 'reclaim',
  beginOutputDeletion: 'deletion',
  // A retention Apply begins one deletion per candidate with the same facts as `beginOutputDeletion`.
  applyWorkspaceRetention: 'deletion',
  settleBackendOutput: 'settlement',
  readBackendSettlement: 'settlement',
};

/** The lane of an operation that sets attempts aside, or undefined for every other operation. */
export function setAsideLane(operation: { readonly kind: string }): SetAsideLane | undefined {
  return Object.hasOwn(OPERATION_LANES, operation.kind) ? OPERATION_LANES[operation.kind] : undefined;
}

/**
 * Records the marker in the caller's transaction; a second refusal of the same attempt keeps the
 * first row. The structured `attempt_set_aside` line is written once, when the row is inserted.
 */
export function recordSetAside(
  db: SqlConnection,
  refusal: AttemptIntegrityError,
  lane: SetAsideLane,
  now: string = new Date().toISOString(),
  log: LogWrite = (line) => process.stderr.write(line),
): void {
  if (!db.isTransaction) throw new StorageError('conflict');
  const { attemptId, runId, organizationId, workspaceId } = refusal.attempt;
  const inserted = db
    .prepare(
      `INSERT OR IGNORE INTO attempt_set_asides(attempt_id,run_id,organization_id,workspace_id,reason,lane,set_aside_at)
  VALUES(?,?,?,?,?,?,?)`,
    )
    .run(attemptId, runId, organizationId, workspaceId, refusal.reason, lane, now);
  if (Number(inserted.changes) !== 1) return;
  const line = { component: 'metadata', event: 'attempt_set_aside', attemptId, runId, reason: refusal.reason, lane };
  log(`${JSON.stringify(line)}\n`);
}

/**
 * Store boundary: an operation of a set-aside lane that failed one attempt's integrity check has
 * already rolled back; the marker is then recorded in its own transaction and the refusal becomes
 * `attempt_set_aside`, which does not stop the backend. Every other failure is rethrown unchanged.
 */
export function setAsideRefusals<T>(db: SqlConnection, operation: { readonly kind: string }, work: () => T): T {
  try {
    return work();
  } catch (error) {
    const lane = setAsideLane(operation);
    if (!(error instanceof AttemptIntegrityError) || lane === undefined) throw error;
    transaction(db, () => recordSetAside(db, error, lane));
    throw new StorageError('attempt_set_aside');
  }
}

/** True when this attempt was set aside; deletion facts refuse it before reading anything else. */
export function attemptSetAside(db: SqlConnection, attemptId: string): boolean {
  return !!db.prepare('SELECT 1 FROM attempt_set_asides WHERE attempt_id=?').get(attemptId.toLowerCase());
}
/** True when the Run has a set-aside attempt; reclamation skips it before reading its facts. */
export function runSetAside(db: SqlConnection, runId: string): boolean {
  return !!db.prepare('SELECT 1 FROM attempt_set_asides WHERE run_id=? LIMIT 1').get(runId.toLowerCase());
}

/** Scoped set-aside rows of up to 256 Runs, keyed by Run; one statement. */
export function setAsideRows(
  db: SqlConnection,
  scope: WorkspaceScope,
  runIds: readonly string[],
): Map<string, readonly Record<string, unknown>[]> {
  const marks = runIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT attempt_id,run_id,reason,lane,set_aside_at FROM attempt_set_asides
  WHERE organization_id=? AND workspace_id=? AND run_id IN (${marks})`,
    )
    .all(scope.organizationId, scope.workspaceId, ...runIds);
  const result = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) result.set(String(row.run_id), [...(result.get(String(row.run_id)) ?? []), row]);
  return result;
}

/** The active attempt's marker as the public value, or null when that attempt was not set aside. */
export function captureSetAside(
  rows: readonly Record<string, unknown>[] | undefined,
  attemptId: string,
): RunSetAside | null {
  const row = rows?.find((candidate) => candidate.attempt_id === attemptId.toLowerCase());
  if (row === undefined) return null;
  const setAsideAt = storedTimestamp(row.set_aside_at);
  if (
    typeof row.reason !== 'string' ||
    !REASONS.includes(row.reason) ||
    typeof row.lane !== 'string' ||
    !LANES.includes(row.lane) ||
    setAsideAt.length !== 24
  )
    throw new StorageError('unavailable');
  return { reason: row.reason as RunSetAside['reason'], lane: row.lane as RunSetAside['lane'], setAsideAt };
}
