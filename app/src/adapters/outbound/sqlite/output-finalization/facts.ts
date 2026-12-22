import type { SqlConnection } from '../connection.js';
import { validate } from '@beetle/contracts';
import type { EventBinding } from '../../../../ports/events.js';
import { StorageError } from '../protocol.js';
export function requireCurrentRun(db: SqlConnection, binding: EventBinding, version: number): void {
  const { key } = binding;
  const a = key.attempt;
  const run = db
    .prepare('SELECT active_attempt_id,version,state FROM runs WHERE id=? AND organization_id=? AND workspace_id=?')
    .get(key.runId, a.organizationId, a.workspaceId);
  if (!run) throw new StorageError('not_found');
  if (
    run.active_attempt_id !== a.attemptId ||
    run.version !== version ||
    !['queued', 'dispatching', 'active', 'finalizing'].includes(String(run.state))
  )
    throw new StorageError('conflict');
}
/** Returns false for an older header; a header beyond the immutable end conflicts. */
export function checkFinalHeader(db: SqlConnection, attempt: string, end: number): boolean {
  const row = db
    .prepare(
      `SELECT CASE WHEN length(CAST(snapshot_json AS BLOB))<=2048 THEN snapshot_json ELSE NULL END header
    FROM execution_records WHERE attempt_id=?`,
    )
    .get(attempt);
  if (!row || typeof row.header !== 'string') throw new StorageError('unavailable');
  const header = validate('AttemptSnapshot', JSON.parse(row.header) as unknown);
  if (!header.ok) throw new StorageError('unavailable');
  if (header.value.lastSeq > end) throw new StorageError('conflict');
  return header.value.lastSeq === end;
}
export function seedZeroCursor(db: SqlConnection, binding: EventBinding): void {
  const { key, journalAuthority } = binding;
  const a = key.attempt;
  if (db.prepare('SELECT attempt_id FROM event_cursors WHERE attempt_id=?').get(a.attemptId)) return;
  db.prepare(
    `INSERT INTO event_cursors(attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,generation)
    VALUES(?,?,?,?,?,?,1)`,
  ).run(a.attemptId, key.runId, a.organizationId, a.workspaceId, a.intentDigest, journalAuthority);
}
export const finalEventsReady = (end: string) => `c.durable_through=${end} AND c.event_count=${end}
 AND c.ack_confirmed_through=${end} AND c.coverage='contiguous' AND c.blocked_reason IS NULL
 AND coalesce((SELECT max(seq) FROM run_events WHERE attempt_id=e.attempt_id AND generation=1),0)=${end}
 AND coalesce((SELECT cumulative_bytes FROM run_events WHERE attempt_id=e.attempt_id AND generation=1 AND seq=${end}),0)=c.retained_bytes`;
/**
 * Decision 055 (migration 049): either the contiguous predicate above, or an exact closure of the
 * blocked log at `end` over a stored prefix that has not moved, with the discard ACK confirmed
 * unless the agent no longer has the attempt (`missing_receipt`).
 */
export const closedEventsReady = (end: string) => `((${finalEventsReady(end)}) OR EXISTS(SELECT 1 FROM event_closures z
 WHERE z.attempt_id=e.attempt_id AND z.generation=1 AND z.closed_through=${end} AND z.reason IS c.blocked_reason
 AND z.durable_through=c.durable_through AND c.event_count=c.durable_through
 AND (z.ack_confirmed_through=${end} OR z.reason='missing_receipt')
 AND coalesce((SELECT max(seq) FROM run_events WHERE attempt_id=e.attempt_id AND generation=1),0)=c.durable_through
 AND coalesce((SELECT cumulative_bytes FROM run_events WHERE attempt_id=e.attempt_id AND generation=1
  AND seq=c.durable_through),0)=c.retained_bytes))`;
export const releasedHeader = `e.execution_charged=0 AND length(CAST(e.snapshot_json AS BLOB))<=2048
 AND json_type(e.snapshot_json,'$.result') IS NULL`;
export function requireRetention(retained: unknown, maximum: unknown): void {
  if (
    typeof retained !== 'number' ||
    !Number.isSafeInteger(retained) ||
    retained < 0 ||
    typeof maximum !== 'number' ||
    !Number.isSafeInteger(maximum)
  )
    throw new StorageError('unavailable');
  // The agent reported more than it reserved: a refusal of this attempt, not a broken store.
  if (retained > maximum) throw new StorageError('capacity_unavailable');
}
