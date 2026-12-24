/** Decision 036, amended: the time and output a run reserves, and why a start is refused for its size. */
import type { Run, RunProblem } from '../api/index.js';
import { recordingBytes } from '../recordings/index.js';
import type { RecordingChoice, RecordingPaths } from '../recordings/index.js';
import { estimatePlan, historyShareBytes } from './estimate.js';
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
/**
 * History that fills its space ends there and the run carries on (decision 092), so this is said, never refused.
 * The minute comes from the estimate, which errs high.
 */
function historyWarning(estimate: PlanEstimate, outputBytes: number): { warning?: string } {
  const room = historyShareBytes(outputBytes, estimate.targetSampled);
  if (estimate.historyBytes <= room) return {};
  const minute = Math.floor((estimate.boundMs * room) / estimate.historyBytes / 60_000);
  const where = minute < 1 ? 'within the first minute' : `at about minute ${minute}`;
  return {
    warning: `Chart history is expected to fill its space ${where}: the run goes on and its totals and pass/fail stay exact, but the per-second history ends there`,
  };
}

/** A limit the request names is used as asked, with what the plan is expected to need. */
function namedOutput(estimate: PlanEstimate, requested: number): SizedLimit {
  return { value: requested, source: 'requested', ...historyWarning(estimate, requested) };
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
 * Output for the plan's chart history, as far as what is allowed reaches; recordings come on top and count against
 * it. Only a run whose recordings leave less than the default output is refused.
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
  const value = Math.max(fallback, Math.min(needed, room));
  const sized = { value, source: needed > fallback ? ('estimated' as const) : ('default' as const) };
  if (needed > fallback && fallback > room) {
    const message = `This run needs about ${megabytesUp(fallback + recordingBytes)} of output; ${megabytesDown(allowed)} is allowed. Record less, or name an output limit to start anyway`;
    return { ...sized, problem: { code: 'output_limit', path: '/budget/outputBytes', message } };
  }
  return { ...sized, ...historyWarning(estimate, value) };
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
