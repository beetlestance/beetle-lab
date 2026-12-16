import type { SqlConnection } from '../connection.js';
import { validate } from '@beetle/contracts';
import type { EventBinding, EventClosureAck, EventClosureState, EventProblem } from '../../../../ports/events.js';
import { transaction } from '../transaction.js';
import { StorageError } from '../protocol.js';
import { bindingArgs, closedCursor, ensureCursor, readState } from './rows.js';
import { readClosure } from './closure-rows.js';

/** A stored log line, never raw text: the fault reasons are visible without reading the run. */
export type LogWrite = (line: string) => void;
const FAULTS: readonly EventProblem[] = ['cursor_expired', 'replay_conflict', 'missing_receipt'];

function finalSequence(db: SqlConnection, binding: EventBinding): number | null {
  const where =
    'WHERE attempt_id=? AND run_id=? AND organization_id=? AND workspace_id=? AND intent_digest=? AND journal_authority=? AND generation=?';
  const rows = db
    .prepare(
      `SELECT final_agent_seq FROM execution_output_sources ${where}
    UNION ALL SELECT final_agent_seq FROM execution_output_absences ${where} LIMIT 2`,
    )
    .all(...bindingArgs(binding), ...bindingArgs(binding));
  if (rows.length === 0) return null;
  const end = rows[0]!.final_agent_seq;
  if (rows.length !== 1 || typeof end !== 'number' || !Number.isSafeInteger(end) || end < 0)
    throw new StorageError('unavailable');
  return end;
}

/**
 * Decision 055: closes a blocked log once the final agent sequence is known (adopted source or
 * absence proof). Idempotent; a clean log, or one whose end is not yet known, returns null.
 */
export function closeLog(db: SqlConnection, binding: EventBinding, write: LogWrite): EventClosureState {
  let created: EventProblem | undefined;
  const result = transaction(db, (): EventClosureState => {
    if (closedCursor(db, binding)) return { binding, closure: readClosure(db, binding) };
    ensureCursor(db, binding);
    const state = readState(db, binding);
    const existing = readClosure(db, binding);
    if (existing || state.blockedReason === null) return { binding, closure: existing };
    const end = finalSequence(db, binding);
    if (end === null) return { binding, closure: null };
    if (end < state.durableThrough) throw new StorageError('unavailable');
    db.prepare(
      'INSERT INTO event_closures(attempt_id,generation,reason,durable_through,closed_through) VALUES (?,1,?,?,?)',
    ).run(binding.key.attempt.attemptId, state.blockedReason, state.durableThrough, end);
    created = state.blockedReason;
    return { binding, closure: readClosure(db, binding) };
  });
  if (created && FAULTS.includes(created)) {
    try {
      write(`${JSON.stringify({ component: 'metadata', event: 'event_log_closed', reason: created })}\n`);
    } catch {
      // A faulty log sink never changes custody.
    }
  }
  return result;
}

function receiptThrough(request: EventClosureAck): number {
  const receipt = validate('AckReceipt', request.receipt);
  const expected = request.binding.key.attempt;
  if (
    !receipt.ok ||
    receipt.value.organizationId !== expected.organizationId ||
    receipt.value.workspaceId !== expected.workspaceId ||
    receipt.value.attemptId !== expected.attemptId ||
    receipt.value.generation !== expected.generation
  )
    throw new StorageError('invalid_input');
  return receipt.value.acknowledgedSeq;
}

/** Stores the agent's receipt for the discard ACK; a receipt below `closedThrough` is refused. */
export function confirmClosure(db: SqlConnection, request: EventClosureAck): EventClosureState {
  const acknowledged = receiptThrough(request);
  const { binding } = request;
  return transaction(db, (): EventClosureState => {
    const closure = readClosure(db, binding);
    if (!closure || closure.reason === 'missing_receipt' || acknowledged < closure.closedThrough)
      throw new StorageError('invalid_input');
    if (closure.ackConfirmedThrough === closure.closedThrough) return { binding, closure };
    db.prepare('UPDATE event_closures SET ack_confirmed_through=closed_through WHERE attempt_id=?').run(
      binding.key.attempt.attemptId,
    );
    return { binding, closure: readClosure(db, binding) };
  });
}
