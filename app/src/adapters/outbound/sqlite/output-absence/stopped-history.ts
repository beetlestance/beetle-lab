import type { SqlConnection, SqlOutputValue } from '../connection.js';
import { LIVE_HISTORY_BYTES } from '@beetle/contracts/api';
import { captureStoredStoppedObservation } from '@beetle/contracts/output-source';
import type { StoppedObservation } from '@beetle/contracts/output-source';
import type { OutputAbsenceState } from '../../../../ports/output-absence.js';
import { sha256 } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { AttemptIntegrityError } from '../attempt-set-aside/refusal.js';
import { directAttemptReads } from '../attempt-reads.js';
import type { AttemptQuery, AttemptReads } from '../attempt-reads.js';
import { expectAdmitted, guardState } from '../guard-state/index.js';

type Permit = StoppedObservation & { attempt: string; proofDigest: string };
/** attempt_id, proof_digest, canonical_json, digest, bytes: the row as the trigger sees it. */
export type StoppedHistoryRow = readonly [unknown, unknown, unknown, unknown, unknown];
/** SQLite only: the exact permit the defence-in-depth trigger callback compares against. */
const originals = new WeakMap<SqlConnection, Permit>();

/** The one comparison both the pre-insert check and the SQLite trigger callback make. */
export function stoppedHistoryRowAllowed(permit: Permit | undefined, row: StoppedHistoryRow): boolean {
  const [attempt, proof, json, digest, bytes] = row;
  return (
    !!permit &&
    permit.attempt === attempt &&
    permit.proofDigest === proof &&
    permit.json === json &&
    permit.digest === digest &&
    permit.bytes === bytes
  );
}
/** Pre-insert check: refuses as `stopped_history_insert` would, before the statement runs. */
export function admitStoppedHistory(permit: Permit, row: StoppedHistoryRow): void {
  expectAdmitted(stoppedHistoryRowAllowed(permit, row), 'stopped history requires exact finalized custody');
}
export function registerStoppedHistory(db: SqlConnection): void {
  db.function('backend_stopped_history_insert', (attempt, proof, json, digest, bytes) =>
    guardState(db).flag('stopped_history') === 'insert' &&
    stoppedHistoryRowAllowed(originals.get(db), [attempt, proof, json, digest, bytes])
      ? 1
      : 0,
  );
}
type Row = Record<string, SqlOutputValue>;
export function eligibleStoppedHistory(proof: OutputAbsenceState, row: Row): boolean {
  return (
    proof.closure.admission.state === 'released' &&
    proof.closure.admission.disposition === 'settled' &&
    proof.closure.finalAgentSeq > 0 &&
    row.history_ready === 1
  );
}

export function retainStoppedHistory(
  db: SqlConnection,
  proof: OutputAbsenceState,
  row: Row,
  observation: StoppedObservation,
): number {
  if (!eligibleStoppedHistory(proof, row)) return 0;
  if (typeof row.retained_payload_bytes !== 'number' || typeof row.maximum_payload_bytes !== 'number')
    throw new StorageError('unavailable');
  if (observation.bytes > row.maximum_payload_bytes - row.retained_payload_bytes) return 0;
  const guards = guardState(db);
  if (!db.isTransaction || guards.flag('stopped_history') !== null) throw new StorageError('unavailable');
  const attempt = proof.binding.key.attempt.attemptId;
  const permit = { ...observation, attempt, proofDigest: proof.proofDigest };
  const values = [attempt, proof.proofDigest, observation.json, observation.digest, observation.bytes] as const;
  admitStoppedHistory(permit, values);
  guards.raise('stopped_history', 'insert', [attempt, proof.proofDigest]);
  originals.set(db, permit);
  try {
    db.prepare(
      'INSERT INTO execution_stopped_history(attempt_id,proof_digest,canonical_json,digest,bytes) VALUES(?,?,?,?,?)',
    ).run(...values);
    return observation.bytes;
  } finally {
    originals.delete(db);
    guards.clear('stopped_history');
  }
}

/** Callers already own the scoped, validated absence proof in the same read. */
export function readRetainedStoppedHistory(db: SqlConnection, proof: OutputAbsenceState): StoppedObservation | null {
  const a = proof.binding.key.attempt;
  const row = db
    .prepare(
      `SELECT proof_digest,digest,bytes,
      CASE WHEN length(CAST(canonical_json AS BLOB))<=? THEN canonical_json END json
      FROM execution_stopped_history WHERE attempt_id=?`,
    )
    .get(LIVE_HISTORY_BYTES, a.attemptId);
  if (!row) return null;
  if (row.proof_digest !== proof.proofDigest) throw new StorageError('unavailable');
  try {
    return captureStoredStoppedObservation(
      { json: row.json, digest: row.digest, bytes: row.bytes },
      { ...a, journalAuthority: proof.binding.journalAuthority },
      sha256,
    );
  } catch {
    throw new StorageError('unavailable');
  }
}

/** Retained event and result bytes; `many` joins from the page's ids so absent rows still count as 0. */
const ABSENCE_RETAINED: AttemptQuery = {
  one: `SELECT coalesce((SELECT retained_bytes FROM event_cursors WHERE attempt_id=?1),0)
      +coalesce((SELECT length(CAST(canonical_json AS BLOB)) FROM execution_output_payloads WHERE attempt_id=?1 AND kind='result'),0) AS retained`,
  many: (marks) => `SELECT a.id AS attempt_id,
      coalesce((SELECT retained_bytes FROM event_cursors c WHERE c.attempt_id=a.id),0)
      +coalesce((SELECT length(CAST(canonical_json AS BLOB)) FROM execution_output_payloads p
        WHERE p.attempt_id=a.id AND p.kind='result'),0) AS retained
    FROM attempts a WHERE a.id IN (${marks})`,
};
export function requireAbsenceCharge(
  db: SqlConnection,
  proof: OutputAbsenceState,
  receiptBytes: unknown,
  verifyHistory: boolean,
  reads: AttemptReads = directAttemptReads(db),
): void {
  const attempt = proof.binding.key.attempt.attemptId;
  // Retention can admit a page in one transaction. Full payload decode belongs to the single-run settlement.
  const h = verifyHistory ? (readRetainedStoppedHistory(db, proof)?.bytes ?? 0) : stoppedHistoryCharge(proof, reads);
  const row = reads.get(ABSENCE_RETAINED, attempt);
  if (typeof row?.retained !== 'number' || receiptBytes !== row.retained + h) {
    const { organizationId, workspaceId } = proof.binding.key.attempt;
    const identity = { attemptId: attempt, runId: proof.binding.key.runId, organizationId, workspaceId };
    throw new AttemptIntegrityError(identity, 'charge_mismatch');
  }
}

const historyColumns = 'proof_digest,bytes,length(CAST(canonical_json AS BLOB)) actual';
const HISTORY_CHARGE: AttemptQuery = {
  one: `SELECT ${historyColumns} FROM execution_stopped_history WHERE attempt_id=?`,
  many: (marks) => `SELECT attempt_id,${historyColumns} FROM execution_stopped_history WHERE attempt_id IN (${marks})`,
};
function stoppedHistoryCharge(proof: OutputAbsenceState, reads: AttemptReads): number {
  const row = reads.get(HISTORY_CHARGE, proof.binding.key.attempt.attemptId);
  if (!row) return 0;
  if (
    row.proof_digest !== proof.proofDigest ||
    typeof row.bytes !== 'number' ||
    row.bytes < 1 ||
    row.bytes > LIVE_HISTORY_BYTES ||
    row.bytes !== row.actual
  )
    throw new StorageError('unavailable');
  return row.bytes;
}
