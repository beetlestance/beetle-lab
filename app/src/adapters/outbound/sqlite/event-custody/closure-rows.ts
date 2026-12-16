import type { SqlConnection } from '../connection.js';
import type { EventBinding, EventClosure, EventCursorState, EventProblem } from '../../../../ports/events.js';
import { StorageError } from '../protocol.js';

const REASONS: readonly EventProblem[] = ['cursor_expired', 'quota_exhausted', 'missing_receipt', 'replay_conflict'];
function natural(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new StorageError('unavailable');
  return value;
}

/** Migration 049 row; corrupt values fail closed as `unavailable`. */
export function readClosure(db: SqlConnection, binding: EventBinding): EventClosure | null {
  const row = db
    .prepare(
      `SELECT reason,durable_through,closed_through,ack_confirmed_through FROM event_closures
    WHERE attempt_id=? AND generation=1`,
    )
    .get(binding.key.attempt.attemptId);
  if (!row) return null;
  const reason = row.reason as EventProblem;
  if (!REASONS.includes(reason)) throw new StorageError('unavailable');
  const closure = {
    reason,
    durableThrough: natural(row.durable_through),
    closedThrough: natural(row.closed_through),
    ackConfirmedThrough: natural(row.ack_confirmed_through),
  };
  const acked = closure.ackConfirmedThrough === 0 || closure.ackConfirmedThrough === closure.closedThrough;
  if (closure.closedThrough < closure.durableThrough || !acked) throw new StorageError('unavailable');
  return closure;
}

/** Same facts as the closure-aware readiness predicate: the closure matches the blocked prefix. */
export function closureSettles(state: EventCursorState, closure: EventClosure | null, end: number): boolean {
  return (
    closure !== null &&
    closure.reason === state.blockedReason &&
    closure.durableThrough === state.durableThrough &&
    closure.closedThrough === end &&
    (closure.reason === 'missing_receipt' || closure.ackConfirmedThrough === end)
  );
}
