import type { SqlConnection, SqlOutputValue } from '../connection.js';
import { LIVE_HISTORY_BYTES } from '@beetle/contracts/api';
import { captureStoredStoppedObservation } from '@beetle/contracts/output-source';
import type { StoppedObservation } from '@beetle/contracts/output-source';
import type { OutputFinalizationRequest } from '../../../../ports/output-finalization.js';
import type { EventBinding } from '../../../../ports/events.js';
import { sha256 } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { directAttemptReads } from '../attempt-reads.js';
import type { AttemptQuery, AttemptReads } from '../attempt-reads.js';
import { expectAdmitted, guardState } from '../guard-state/index.js';
import { enqueueChartJob } from '../chart-jobs/index.js';

type Permit = StoppedObservation & { attemptId: string; sourceDigest: string };
/** attempt_id, source_digest, canonical_json, digest, bytes: the row as the trigger sees it. */
export type SourceStoppedHistoryRow = readonly [unknown, unknown, unknown, unknown, unknown];
/** SQLite only: the exact permit the defence-in-depth trigger callback compares against. */
const originals = new WeakMap<SqlConnection, Permit>();

/** The one comparison both the pre-insert check and the SQLite trigger callback make. */
export function sourceStoppedHistoryRowAllowed(permit: Permit | undefined, row: SourceStoppedHistoryRow): boolean {
  const [attempt, source, json, digest, bytes] = row;
  return (
    !!permit &&
    permit.attemptId === attempt &&
    permit.sourceDigest === source &&
    permit.json === json &&
    permit.digest === digest &&
    permit.bytes === bytes
  );
}
/** Pre-insert check: refuses as `source_stopped_history_insert` would, before the statement runs. */
export function admitSourceStoppedHistory(permit: Permit, row: SourceStoppedHistoryRow): void {
  expectAdmitted(
    sourceStoppedHistoryRowAllowed(permit, row),
    'source stopped history requires exact finalized custody',
  );
}
export function registerSourceStoppedHistory(db: SqlConnection): void {
  db.function('backend_source_stopped_history_insert', (attempt, source, json, digest, bytes) =>
    guardState(db).flag('source_stopped_history') === 'insert' &&
    sourceStoppedHistoryRowAllowed(originals.get(db), [attempt, source, json, digest, bytes])
      ? 1
      : 0,
  );
}

/**
 * The agent's hold joins the chart worker's queue in the finalisation transaction (decision 065).
 * Nothing here reads or charges the raw files; the old observation tables stay readable below.
 */
export function retainSourceStoppedHistory(
  db: SqlConnection,
  request: OutputFinalizationRequest,
  row: Record<string, SqlOutputValue>,
): 'fetch' | 'done' {
  const history = request.stoppedHistory;
  if (history === undefined) return 'done';
  if (history === 'fetch') return eligible(row) ? 'fetch' : 'done';
  if (!eligible(row) || row.final_agent_seq !== history.finalAgentSeq) throw new StorageError('invalid_input');
  if (history.observation !== null)
    enqueueChartJob(db, {
      binding: request.binding,
      path: 'source',
      observation: history.observation,
      nowMs: Date.now(),
    });
  return 'done';
}

function eligible(row: Record<string, SqlOutputValue>): boolean {
  return row.history_ready === 1 && (row.state === 'errored' || row.state === 'cancelled');
}

export function readSourceStoppedHistory(
  db: SqlConnection,
  binding: EventBinding,
  sourceDigest: string,
): StoppedObservation | null {
  const attempt = binding.key.attempt;
  const row = db
    .prepare(
      `SELECT source_digest,digest,bytes,
    CASE WHEN length(CAST(canonical_json AS BLOB))<=? THEN canonical_json END json
    FROM execution_source_stopped_history WHERE attempt_id=?`,
    )
    .get(LIVE_HISTORY_BYTES, attempt.attemptId);
  if (!row) return null;
  if (row.source_digest !== sourceDigest) throw new StorageError('unavailable');
  try {
    return captureStoredStoppedObservation(
      { json: row.json, bytes: row.bytes, digest: row.digest },
      { ...attempt, journalAuthority: binding.journalAuthority },
      sha256,
    );
  } catch {
    throw new StorageError('unavailable');
  }
}

const historyColumns = 'source_digest,bytes,length(CAST(canonical_json AS BLOB)) actual';
const SOURCE_HISTORY_CHARGE: AttemptQuery = {
  one: `SELECT ${historyColumns}
    FROM execution_source_stopped_history WHERE attempt_id=?`,
  many: (marks) =>
    `SELECT attempt_id,${historyColumns} FROM execution_source_stopped_history WHERE attempt_id IN (${marks})`,
};
export function sourceStoppedHistoryCharge(
  db: SqlConnection,
  binding: EventBinding,
  sourceDigest: string,
  reads: AttemptReads = directAttemptReads(db),
): number {
  const row = reads.get(SOURCE_HISTORY_CHARGE, binding.key.attempt.attemptId);
  if (!row) return 0;
  if (
    row.source_digest !== sourceDigest ||
    typeof row.bytes !== 'number' ||
    row.bytes < 1 ||
    row.bytes > LIVE_HISTORY_BYTES ||
    row.bytes !== row.actual
  )
    throw new StorageError('unavailable');
  return row.bytes;
}
