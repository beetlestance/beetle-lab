import { planLoad } from '@beetle/contracts/run-plan';
import type { PlanLoad } from '@beetle/contracts/run-plan';
import { problem } from './types.js';
import type { EnvironmentSettings, RunProblem } from './types.js';

export { planLoad };
export type { PlanLoad };
function unboundedMessage(load: PlanLoad, allowed: number): string {
  const [zero] = load.zeroTimeUnit;
  const why = zero
    ? `Scenario ${load.zeroTimeUnit.join(', ')} has a time unit of zero, so its rate cannot be counted; give it a time unit such as 1s`
    : `Scenario ${load.unbounded.join(', ')} has a request without a wait, so its rate has no bound`;
  return `${why}; this environment allows ${allowed} a second`;
}
/** Checked before the run; nothing throttles during it. */
export function limitProblems(load: PlanLoad, limits: EnvironmentSettings['limits']): RunProblem[] {
  const { maxRequestsPerSecond: allowed, maxDurationMs: longest } = limits;
  const problems: RunProblem[] = [];
  const rateField = '/limits/maxRequestsPerSecond';
  const peak = load.peakRequestsPerSecond;
  if (allowed !== null && peak === null) {
    problems.push(problem('rate_unbounded', rateField, unboundedMessage(load, allowed)));
  } else if (allowed !== null && peak !== null && peak > allowed) {
    const message = `Peak load is ${peak} requests a second; this environment allows ${allowed}`;
    problems.push(problem('rate_limit', rateField, message));
  }
  if (longest !== null && load.durationMs > longest) {
    const message = `The plan can take ${Math.ceil(load.durationMs / 1000)} s; this environment allows ${Math.floor(longest / 1000)} s`;
    problems.push(problem('duration_limit', '/limits/maxDurationMs', message));
  }
  return problems;
}
