/** Decision 036, amended: the time and output a run reserves, and why a start is refused for its size. */
import type { Run, RunProblem } from '../api/index.js';
import { recordingBytes } from '../recordings/index.js';
import type { RecordingChoice, RecordingPaths } from '../recordings/index.js';
import { estimatePlan, HISTORY_LIMIT_BYTES } from './estimate.js';
import type { PlanEstimate } from './estimate.js';
import { planNeeds } from './needs.js';
import { megabytesDown, megabytesUp } from './units.js';

/** How a refusal for a run's size opens, at the start and before it. */
export const CANNOT_START_AS_PLANNED = 'The run cannot start as planned';

type Source = NonNullable<Run['sizing']>['timeoutMs'];
export interface SizedLimit {
  readonly value: number;
  readonly source: Source;
  readonly warning?: string;
  readonly problem?: RunProblem;
}
const seconds = (ms: number) => `${Math.ceil(ms / 1000)} s`;
/** No output limit keeps more chart history than this, so naming a larger one does not help. */
const pastHistoryLimit = (estimate: PlanEstimate) => estimate.historyBytes > HISTORY_LIMIT_BYTES;
const historyWarning = () =>
  `If the plan runs its full length, its chart history may pass the ${megabytesDown(HISTORY_LIMIT_BYTES)} a run keeps and the run stops early`;
const START_ANYWAY = 'or name an output limit to start anyway';

/** A limit the request names is used as asked, with what the plan is expected to need. */
function namedOutput(estimate: PlanEstimate, requested: number): SizedLimit {
  const short = `Chart history for this plan needs an output limit of about ${megabytesUp(estimate.outputBytes)}; this run has ${megabytesDown(requested)} and may stop early`;
  const warning = pastHistoryLimit(estimate) ? historyWarning() : requested < estimate.outputBytes ? short : undefined;
  return { value: requested, source: 'requested', ...(warning ? { warning } : {}) };
}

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
  if (requested !== undefined) return namedOutput(estimate, requested);
  const room = allowed - recordingBytes;
  const needed = Math.max(fallback, estimate.outputBytes);
  const source = needed > fallback ? 'estimated' : 'default';
  if (needed === fallback || (!pastHistoryLimit(estimate) && needed <= room)) return { value: needed, source };
  const value = Math.max(fallback, Math.min(needed, room));
  const tooMuchHistory = estimate.leastHistoryBytes > HISTORY_LIMIT_BYTES;
  if (tooMuchHistory || Math.max(fallback, estimate.leastOutputBytes) > room) {
    const message = tooMuchHistory
      ? `Chart history for this plan needs about ${megabytesUp(estimate.leastHistoryBytes)}; a run keeps ${megabytesDown(HISTORY_LIMIT_BYTES)} at most. Shorten the test or use fewer requests, ${START_ANYWAY}`
      : `This run needs about ${megabytesUp(estimate.leastOutputBytes + recordingBytes)} of output; ${megabytesDown(allowed)} is allowed. Shorten the test or record less, ${START_ANYWAY}`;
    return { value, source, problem: { code: 'output_limit', path: '/budget/outputBytes', message } };
  }
  const warning = pastHistoryLimit(estimate)
    ? historyWarning()
    : `If the plan runs its full length, its chart history may not fit ${megabytesDown(allowed)} of output and the run stops early`;
  return { value, source, warning };
}

export interface TimeAndOutput {
  readonly timeoutMs: number;
  readonly outputBytes: number;
}

/**
 * Both limits of one start, from the plan in `config`. `defaults` are the settings' run defaults and `allowed` the
 * most a run here may have. The server's start, its preview and the start dialog all judge with this.
 */
export function sizeLimits(input: {
  config: Readonly<Record<string, unknown>>;
  choice: RecordingChoice | undefined;
  requested: Partial<TimeAndOutput> | undefined;
  defaults: TimeAndOutput;
  allowed: TimeAndOutput;
}) {
  const { config, requested, defaults, allowed } = input;
  const plan = estimatePlan(planNeeds(config), config.targetSampling !== undefined);
  const time = sizeTimeout(plan, requested?.timeoutMs, defaults.timeoutMs, allowed.timeoutMs);
  const recordings = recordingBytes(config.recordings as RecordingPaths | undefined, input.choice);
  const output = sizeOutput(plan, requested?.outputBytes, defaults.outputBytes, allowed.outputBytes, recordings);
  const problems = [time, output].flatMap((limit) => (limit.problem ? [limit.problem] : []));
  return { plan, time, output, problems };
}
