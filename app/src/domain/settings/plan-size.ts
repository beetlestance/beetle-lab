import type { Run } from '@beetle/contracts/api';
import { HISTORY_LIMIT_BYTES } from '@beetle/contracts/run-plan';
import type { PlanEstimate } from '@beetle/contracts/run-plan';
import type { RunProblem } from '../environments/index.js';

const MiB = 1_048_576;

type Source = NonNullable<Run['sizing']>['timeoutMs'];
export interface SizedLimit {
  readonly value: number;
  readonly source: Source;
  readonly warning?: string;
  readonly problem?: RunProblem;
}
const seconds = (ms: number) => `${Math.ceil(ms / 1000)} s`;
const size = (bytes: number) => `${Math.ceil(bytes / MiB)} MiB`;

/** A time the request names is respected; otherwise it covers the plan, and a plan that cannot fit is refused. */
export function sizeTimeout(
  estimate: PlanEstimate,
  requested: number | undefined,
  fallback: number,
  allowed: number,
): SizedLimit {
  const needed = estimate.timeoutMs;
  if (requested !== undefined) {
    const short = requested < estimate.leastMs;
    return {
      value: requested,
      source: 'requested',
      ...(short ? { warning: `The plan needs about ${seconds(needed)}; this run stops at ${seconds(requested)}` } : {}),
    };
  }
  if (needed <= fallback) return { value: fallback, source: 'default' };
  if (needed <= allowed) return { value: needed, source: 'estimated' };
  const message = `The load plan needs about ${seconds(needed)}; a run here may take ${seconds(allowed)} at most`;
  if (estimate.leastMs > allowed)
    return { value: allowed, source: 'estimated', problem: { code: 'duration_limit', path: '/loadPlan', message } };
  return { value: allowed, source: 'estimated', ...(estimate.longestMs > allowed ? { warning: message } : {}) };
}

/**
 * Output for the plan's chart history; recordings come on top and count against what is allowed. What the
 * fixed-length part cannot keep is refused. What only the longest the plan can run cannot keep is a warning.
 */
export function sizeOutput(
  estimate: PlanEstimate,
  requested: number | undefined,
  fallback: number,
  allowed: number,
  recordingBytes: number,
): SizedLimit {
  if (requested !== undefined) {
    const warning = `Chart history for this plan needs an output limit of about ${size(estimate.outputBytes)}; this run has ${size(requested)} and may stop early`;
    return { value: requested, source: 'requested', ...(requested < estimate.outputBytes ? { warning } : {}) };
  }
  const room = allowed - recordingBytes;
  const needed = Math.max(fallback, estimate.outputBytes);
  const source = needed > fallback ? 'estimated' : 'default';
  if (needed === fallback || (estimate.historyBytes <= HISTORY_LIMIT_BYTES && needed <= room))
    return { value: needed, source };
  const value = Math.max(fallback, Math.min(needed, room));
  const tooMuchHistory = estimate.leastHistoryBytes > HISTORY_LIMIT_BYTES;
  if (tooMuchHistory || Math.max(fallback, estimate.leastOutputBytes) > room) {
    const message = tooMuchHistory
      ? `Chart history for this plan needs about ${size(estimate.leastHistoryBytes)}; a run keeps ${size(HISTORY_LIMIT_BYTES)} at most. Shorten the test or use fewer requests`
      : `This run needs about ${size(estimate.leastOutputBytes + recordingBytes)} of output; ${size(allowed)} is allowed. Shorten the test or record less`;
    return { value, source, problem: { code: 'output_limit', path: '/budget/outputBytes', message } };
  }
  const warning = `If the plan runs its full length, its chart history may not fit ${size(allowed)} of output and the run stops early`;
  return { value, source, warning };
}
