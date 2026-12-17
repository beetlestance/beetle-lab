import type { SqlConnection, SqlOutputValue } from '../connection.js';
import { BACKEND_CLEANUP_CONTROL_BYTES } from '../../../../ports/cleanup-control.js';
import { cleanupControlPresent } from '../cleanup-control/index.js';
import type { CleanupOriginal } from '../cleanup-control/index.js';
import { unsentWitness } from './unsent.js';
import { attemptSetAside } from '../attempt-set-aside/index.js';
import { batchedAttemptReads, directAttemptReads } from '../attempt-reads.js';
import type { AttemptReads } from '../attempt-reads.js';

type Row = Record<string, SqlOutputValue>;
/**
 * The per-attempt rows deletion facts start from. `directFactRows` reads one attempt per
 * call, as captureFacts always did; `batchedFactRows` reads a whole retention window's
 * attempts up front, six statements in all, and answers each call from those rows; its
 * `attempts` reads each custody query once for the whole window.
 */
export interface DeletionFactRows {
  record(attemptId: string): Row | undefined;
  /** The record of this attempt owned by this run (execution_records is keyed by attempt). */
  ownedRecord(runId: string, attemptId: string): Row | undefined;
  unsent(attemptId: string): boolean;
  source(attemptId: string): Row | undefined;
  absence(attemptId: string): Row | undefined;
  cleanupControl(key: CleanupOriginal): boolean;
  /** Whether this attempt carries a set-aside marker (decision 064). */
  setAside(attemptId: string): boolean;
  /** The custody, proof and charge reads behind each fact, batched with the rows above. */
  readonly attempts: AttemptReads;
}

export function directFactRows(db: SqlConnection): DeletionFactRows {
  return {
    record: (attemptId) => db.prepare('SELECT * FROM execution_records WHERE attempt_id=?').get(attemptId),
    ownedRecord: (runId, attemptId) =>
      db.prepare('SELECT * FROM execution_records WHERE run_id=? AND attempt_id=?').get(runId, attemptId),
    unsent: (attemptId) => !!db.prepare(`SELECT 1 FROM attempts a WHERE a.id=? AND ${unsentWitness}`).get(attemptId),
    source: (attemptId) => db.prepare('SELECT * FROM execution_output_finalizations WHERE attempt_id=?').get(attemptId),
    absence: (attemptId) =>
      db.prepare('SELECT * FROM execution_output_absence_finalizations WHERE attempt_id=?').get(attemptId),
    cleanupControl: (key) => cleanupControlPresent(db, key),
    setAside: (attemptId) => attemptSetAside(db, attemptId),
    attempts: directAttemptReads(db),
  };
}

const marks = (count: number) => Array.from({ length: count }, () => '?').join(',');
function byAttempt(db: SqlConnection, sql: string, attempts: readonly string[], ...extra: number[]) {
  const rows = new Map<string, Row>();
  for (const row of db.prepare(sql).all(...attempts, ...extra)) rows.set(String(row.attempt_id), row);
  return rows;
}
/** Every attempt id must be one the window projected; others fall back to a direct read. */
export function batchedFactRows(db: SqlConnection, attemptIds: readonly string[]): DeletionFactRows {
  const attempts = [...new Set(attemptIds)];
  const direct = directFactRows(db);
  if (attempts.length === 0) return direct;
  const keys = marks(attempts.length);
  const records = byAttempt(db, `SELECT * FROM execution_records WHERE attempt_id IN (${keys})`, attempts);
  const unsent = byAttempt(
    db,
    `SELECT a.id AS attempt_id FROM attempts a WHERE a.id IN (${keys}) AND ${unsentWitness}`,
    attempts,
  );
  const sources = byAttempt(db, `SELECT * FROM execution_output_finalizations WHERE attempt_id IN (${keys})`, attempts);
  const absences = byAttempt(
    db,
    `SELECT * FROM execution_output_absence_finalizations WHERE attempt_id IN (${keys})`,
    attempts,
  );
  const controls = byAttempt(
    db,
    `SELECT attempt_id,run_id,organization_id,workspace_id FROM backend_cleanup_controls
    WHERE attempt_id IN (${keys}) AND policy_version=1 AND reserved_bytes=?`,
    attempts,
    BACKEND_CLEANUP_CONTROL_BYTES,
  );
  const asides = byAttempt(db, `SELECT attempt_id FROM attempt_set_asides WHERE attempt_id IN (${keys})`, attempts);
  const known = new Set(attempts);
  return {
    attempts: batchedAttemptReads(db, attempts),
    record: (attemptId) => (known.has(attemptId) ? records.get(attemptId) : direct.record(attemptId)),
    ownedRecord: (runId, attemptId) => {
      if (!known.has(attemptId)) return direct.ownedRecord(runId, attemptId);
      const row = records.get(attemptId);
      return row !== undefined && row.run_id === runId ? row : undefined;
    },
    unsent: (attemptId) => (known.has(attemptId) ? unsent.has(attemptId) : direct.unsent(attemptId)),
    source: (attemptId) => (known.has(attemptId) ? sources.get(attemptId) : direct.source(attemptId)),
    absence: (attemptId) => (known.has(attemptId) ? absences.get(attemptId) : direct.absence(attemptId)),
    setAside: (attemptId) => (known.has(attemptId) ? asides.has(attemptId) : direct.setAside(attemptId)),
    cleanupControl: (key) => {
      if (!known.has(key.attemptId)) return direct.cleanupControl(key);
      const row = controls.get(key.attemptId);
      return (
        row !== undefined &&
        row.run_id === key.runId &&
        row.organization_id === key.organizationId &&
        row.workspace_id === key.workspaceId
      );
    },
  };
}
