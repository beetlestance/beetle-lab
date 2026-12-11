import type { AttemptSnapshot } from '@beetle/contracts';
import { immutableSnapshot, requireRule } from '../namespaces/index.js';
import { captureIdentity, captureInput, captureSnapshot } from './input.js';
import { mergeAdmission } from './admission.js';
import { mergeSequence } from './sequence.js';
import type { AttemptObservationInput } from './types.js';
export type { AttemptIdentity, AttemptObservationInput } from './types.js';
export { MAX_ATTEMPT_OBSERVATION_BYTES } from './input.js';
/** Pure bounded observation merge; no event ACK, release or outcome authority. */
export function mergeAttemptSnapshot(input: AttemptObservationInput): Readonly<AttemptSnapshot> {
  const captured = captureInput(input);
  const expected = captureIdentity(captured.expected);
  const incoming = captureSnapshot(captured.incoming, expected);
  const previous = captured.previous === null ? null : captureSnapshot(captured.previous, expected);
  const sequence = mergeSequence(previous, incoming);
  const admission = mergeAdmission(previous?.admission, incoming.admission);
  const systemStopReason = mergeSystemStop(previous, incoming, sequence.lastSeq);
  const snapshot: AttemptSnapshot = {
    ...withoutWait(sequence),
    ...currentWait(sequence.state, admission, incoming),
    cancelRequested: (previous?.cancelRequested ?? false) || incoming.cancelRequested,
    retainedStartSeq: Math.max(previous?.retainedStartSeq ?? 0, incoming.retainedStartSeq),
    ...(admission === undefined ? {} : { admission }),
    ...(systemStopReason === undefined ? {} : { systemStopReason }),
  };
  return immutableSnapshot(snapshot);
}

function withoutWait(value: AttemptSnapshot): AttemptSnapshot {
  const copy = { ...value };
  delete copy.admissionWait;
  return copy;
}
/** Advisory and latest-wins: the newest reply names the current wait, and admission ends it. */
function currentWait(
  state: AttemptSnapshot['state'],
  admission: AttemptSnapshot['admission'],
  incoming: AttemptSnapshot,
): Pick<AttemptSnapshot, 'admissionWait'> {
  if (state !== 'offered' || (admission !== undefined && admission.state !== 'queued')) return {};
  return incoming.admissionWait === undefined ? {} : { admissionWait: incoming.admissionWait };
}

function mergeSystemStop(previous: AttemptSnapshot | null, incoming: AttemptSnapshot, lastSeq: number) {
  const retained = previous?.systemStopReason;
  const observed = incoming.systemStopReason;
  requireRule(retained === undefined || previous?.lastSeq === lastSeq);
  requireRule(observed === undefined || incoming.lastSeq === lastSeq);
  requireRule(retained === undefined || observed === undefined || retained === observed);
  return retained === undefined ? observed : retained;
}
