import { encodeJson } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { RunSetAsideClearance } from '@beetle/contracts/api';
import { immutableSnapshot, requireRule, sameScope, sameUuid } from '../../domain/namespaces/index.js';
import { SetAsideClearanceRefused } from '../../ports/runs.js';
import type {
  ClearRunSetAsideCommand,
  RunSetAsideClearanceOutcome,
  RunSetAsideClearanceStore,
  SetAsideClearanceRefusal,
} from '../../ports/runs.js';
import { runSnapshot } from './response.js';

const REFUSALS: readonly SetAsideClearanceRefusal[] = [
  'not_set_aside',
  'event_history_mismatch',
  'copy_release_mismatch',
  'output_mismatch',
  'absence_mismatch',
  'charge_mismatch',
  'deletion_mismatch',
];

/** A bounded clearance command: the route's Run, the request and the server clock. */
export function prepareClearSetAsideCommand(command: ClearRunSetAsideCommand): ClearRunSetAsideCommand {
  const copy = JSON.parse(encodeJson(command, 2048)) as ClearRunSetAsideCommand;
  requireRule(Object.keys(copy).every((key) => ['kind', 'id', 'clearedAt', 'request'].includes(key)));
  requireRule(
    copy.kind === 'clearRunSetAside' &&
      validateApi('Uuid', copy.id).ok &&
      validateApi('RunTimestamp', copy.clearedAt).ok &&
      validateApi('RunSetAsideClearanceRequest', copy.request).ok,
  );
  const { kind, id, clearedAt, request } = copy;
  return immutableSnapshot({ kind, id, clearedAt, request });
}

/** One clearance answers exactly one command: Run, scope, request and attempt. */
export function checkedClearanceOutcome(input: unknown, command: ClearRunSetAsideCommand): RunSetAsideClearanceOutcome {
  const value = runSnapshot(input, 2048) as { kind?: unknown; reason?: unknown; clearance?: unknown };
  if (value?.kind === 'refused' && REFUSALS.includes(value.reason as SetAsideClearanceRefusal))
    return { kind: 'refused', reason: value.reason as SetAsideClearanceRefusal };
  const checked = validateApi('RunSetAsideClearance', value?.kind === 'cleared' ? value.clearance : undefined);
  if (!checked.ok || !clearanceMatches(checked.value, command)) throw new Error('Invalid set-aside clearance');
  return { kind: 'cleared', clearance: checked.value };
}
function clearanceMatches(clearance: RunSetAsideClearance, command: ClearRunSetAsideCommand): boolean {
  return (
    sameScope(clearance.scope, command.request.scope) &&
    sameUuid(clearance.id, command.id) &&
    sameUuid(clearance.requestId, command.request.requestId) &&
    sameUuid(clearance.attemptId, command.request.attemptId)
  );
}

/**
 * Decision 064: clears the marker only when the store re-ran the checks and they passed; any
 * refusal changed nothing and becomes `SetAsideClearanceRefused` (HTTP 409 with the reason).
 */
export async function clearRunSetAside(input: {
  command: ClearRunSetAsideCommand;
  store: RunSetAsideClearanceStore;
}): Promise<RunSetAsideClearance> {
  const expected = prepareClearSetAsideCommand(input.command);
  const outcome = checkedClearanceOutcome(await input.store.clearSetAside(runSnapshot(expected)), expected);
  if (outcome.kind === 'refused') throw new SetAsideClearanceRefused(outcome.reason);
  return outcome.clearance;
}
