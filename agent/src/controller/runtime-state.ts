import type { Reservation } from '../admission/index.js';
import type { LaunchState } from '../supervisor/index.js';
import { ControllerError } from './types.js';
import type { Scope } from '../admission/index.js';
import { sameSourceFact } from './source-recovery.js';
export function reservation(input: unknown): Reservation {
  if (!input || typeof input !== 'object' || !('status' in input)) throw new ControllerError('journal');
  return input as Reservation;
}
export function unstartedCancelled(state: LaunchState, cancelRequested: boolean): boolean {
  return state.launch === 'unclaimed' && (cancelRequested || state.cancellation !== 'none');
}
export function runtimeStopped(state: LaunchState): boolean {
  const view = state.observation;
  return (
    state.launch !== 'unknown' &&
    state.launch !== 'unclaimed' &&
    view !== null &&
    (view.state === 'exited' || view.state === 'created')
  );
}
/**
 * An engine an agent restart may leave alone: the next agent reattaches to it (execution protocol). One
 * that was never started ('created') is stopped, because a restarted agent only inspects and never starts.
 */
export function survivesShutdown(state: LaunchState): boolean {
  const view = state.observation;
  return state.cancellation === 'none' && view !== null && view.state !== 'created' && view.state !== 'missing';
}
/** An unstarted attempt is released only with no launch effect recorded against it. */
export function checkAborted(current: Reservation, expected: Scope): void {
  const key = {
    organizationId: current.organizationId,
    workspaceId: current.workspaceId,
    attemptId: current.attemptId,
    generation: current.generation,
  };
  const empty = [
    'createToken',
    'specDigest',
    'runtimeId',
    'startToken',
    'startClaimedAt',
    'launchSettlement',
    'releaseEvidence',
  ] as const;
  if (
    current.status !== 'released' ||
    current.aborted !== true ||
    current.launchClosed !== true ||
    current.launchEpoch !== 0 ||
    !sameSourceFact(key, expected) ||
    !empty.every((field) => current[field] === null)
  )
    throw new ControllerError('journal');
}
