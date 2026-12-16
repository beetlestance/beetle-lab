import { encodeJson } from '@beetle/contracts';
import { EVENT_MAX_RETAINED_ROWS } from '../../../../domain/events/index.js';
import type { EventBinding } from '../../../../domain/events/index.js';
import { EVENT_STATE_BYTES } from '../../../../ports/events.js';
import type { EventClosure, EventClosureState, EventCustodyStore } from '../../../../ports/events.js';
import type { RunnerGateway } from '../../../../ports/runner.js';
import { ackReceipt, reply } from './replies.js';
import { fields, integer, invalid, sameBinding } from './state.js';

const REASONS = ['cursor_expired', 'quota_exhausted', 'missing_receipt', 'replay_conflict'];
export interface ClosureOperations {
  close: EventCustodyStore['close'];
  confirmClosure: EventCustodyStore['confirmClosure'];
  attempt: RunnerGateway['attempt'];
  signal: AbortSignal;
  stopped(): boolean;
}

/** Validates a store closure reply without trusting its carrier. */
export function closureState(input: unknown, binding: EventBinding): EventClosure | null {
  fields(input, ['binding', 'closure']);
  const value = JSON.parse(encodeJson(input, EVENT_STATE_BYTES)) as EventClosureState;
  sameBinding(value.binding, binding);
  if (value.closure === null) return null;
  const closure = fields(value.closure, ['reason', 'durableThrough', 'closedThrough', 'ackConfirmedThrough']);
  const { reason, durableThrough, closedThrough, ackConfirmedThrough } = closure;
  if (
    !REASONS.includes(reason as string) ||
    !integer(durableThrough, EVENT_MAX_RETAINED_ROWS) ||
    !integer(closedThrough) ||
    closedThrough < durableThrough ||
    ![0, closedThrough].includes(ackConfirmedThrough as number) ||
    (reason === 'missing_receipt' && ackConfirmedThrough !== 0)
  )
    return invalid();
  return Object.freeze(closure) as unknown as EventClosure;
}

/**
 * Decision 055: a blocked log closes once its final sequence is known; then one discard ACK
 * through `closedThrough` lets the agent prune events the backend never stored. Negative or
 * uncertain ACK replies record nothing: the first problem stands and the next turn retries.
 */
export async function closeBlocked(operations: ClosureOperations, binding: EventBinding): Promise<void> {
  const closure = closureState(await operations.close(binding), binding);
  if (!closure || operations.stopped() || closure.reason === 'missing_receipt') return;
  if (closure.ackConfirmedThrough === closure.closedThrough) return;
  const client = operations.attempt({ ...binding.key.attempt, journalAuthority: binding.journalAuthority });
  const { organizationId, workspaceId, attemptId, generation } = binding.key.attempt;
  const throughSeq = closure.closedThrough;
  const body = { protocolVersion: '1.0' as const, organizationId, workspaceId, attemptId, generation, throughSeq };
  const result = reply(await client.ack(body, operations.signal), binding, closure.durableThrough);
  if (!result.ok) return;
  const receipt = ackReceipt(result.value, binding, throughSeq, Number.MAX_SAFE_INTEGER);
  // A positive discard ACK keeps confirmation custody after stop, as an ordinary ACK does.
  const confirmed = closureState(await operations.confirmClosure({ binding, receipt }), binding);
  if (!confirmed || confirmed.ackConfirmedThrough !== confirmed.closedThrough) invalid();
}
