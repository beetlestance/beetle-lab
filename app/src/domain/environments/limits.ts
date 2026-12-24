import { problem } from './types.js';
import type { Config, EnvironmentSettings, RunProblem } from './types.js';

type Scenario = Record<string, unknown> & { id: string; name: string; executor: string };
type Entry = { wait: { durationMs: number } };
type Stage = { duration: string; target: number };
const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;

function milliseconds(value: unknown): number {
  const match = /^(0|[1-9][0-9]{0,8})(ms|s|m|h)$/.exec(String(value));
  return match ? Number(match[1]) * UNITS[match[2] as keyof typeof UNITS] : 0;
}
const stages = (scenario: Scenario) => (scenario.stages ?? []) as Stage[];
const total = (list: readonly Stage[]) => list.reduce((sum, stage) => sum + milliseconds(stage.duration), 0);

function activeMs(scenario: Scenario): number {
  if (scenario.executor === 'ramp-until') {
    const span = Number(scenario.maxRate) - Number(scenario.startRate);
    const steps = Math.max(1, Math.ceil(span / Number(scenario.stepRate)));
    return steps * milliseconds(scenario.stepDuration);
  }
  if (scenario.stages) return total(stages(scenario));
  return milliseconds(scenario.duration ?? scenario.maxDuration);
}
/** From the start of the run until this scenario can no longer be running: the load plan's upper bound. */
function window(scenario: Scenario): { start: number; end: number } {
  const start = milliseconds(scenario.startTime);
  const stop = milliseconds(scenario.gracefulStop);
  const down = scenario.executor === 'ramping-vus' ? milliseconds(scenario.gracefulRampDown) : 0;
  return { start, end: start + activeMs(scenario) + stop + down };
}
/** A time unit of nothing gives a rate no bound, and is not a wait that is missing. */
const zeroTimeUnit = (scenario: Scenario) => scenario.timeUnit !== undefined && !milliseconds(scenario.timeUnit);
/** Requests a second for an arrival-rate executor: one request an iteration. */
function arrivalRate(scenario: Scenario): number | null {
  const unit = milliseconds(scenario.timeUnit);
  const per = (rate: number) => (rate * 1000) / unit;
  if (scenario.executor === 'constant-arrival-rate') return per(Number(scenario.rate));
  if (scenario.executor === 'ramp-until') return per(Number(scenario.maxRate));
  if (scenario.executor !== 'ramping-arrival-rate') return null;
  return per(Math.max(Number(scenario.startRate), ...stages(scenario).map((stage) => stage.target)));
}
function peakVus(scenario: Scenario): number {
  if (scenario.executor !== 'ramping-vus') return Number(scenario.vus);
  return Math.max(Number(scenario.startVUs), ...stages(scenario).map((stage) => stage.target));
}
/** A VU executor sends as fast as its shortest wait lets it; a request without a wait has no bound. */
function rate(scenario: Scenario, entries: readonly Entry[]): number | null {
  if (zeroTimeUnit(scenario)) return null;
  const arrival = arrivalRate(scenario);
  if (arrival !== null) return arrival;
  const shortest = Math.min(...entries.map((entry) => entry.wait.durationMs));
  if (!(shortest > 0)) return null;
  return peakVus(scenario) * Math.ceil(1000 / shortest);
}
export interface PlanLoad {
  /** Highest request rate the plan can send, overlapping scenarios added; null when nothing bounds it. */
  readonly peakRequestsPerSecond: number | null;
  readonly durationMs: number;
  /** Scenarios that have no bound. */
  readonly unbounded: readonly string[];
  /** Those of them whose time unit is zero, which is not a wait that is missing. */
  readonly zeroTimeUnit: readonly string[];
}
export function planLoad(config: Config): PlanLoad {
  const scenarios = (config.loadPlan as { scenarios: Scenario[] }).scenarios;
  const selections = config.selections as { scenarioId: string; entries: Entry[] }[];
  const loads = scenarios.map((scenario) => ({
    name: scenario.name,
    ...window(scenario),
    rate: rate(scenario, selections.find((item) => item.scenarioId === scenario.id)?.entries ?? []),
  }));
  const unbounded = loads.filter((load) => load.rate === null).map((load) => load.name);
  // The sum only grows when a scenario starts, so the peak is at one of the starts.
  const at = (time: number) =>
    loads.reduce((sum, load) => sum + (load.start <= time && time < load.end ? (load.rate ?? 0) : 0), 0);
  const peak = Math.max(0, ...loads.map((load) => at(load.start)));
  return {
    peakRequestsPerSecond: unbounded.length ? null : Math.round(peak * 1000) / 1000,
    durationMs: Math.max(0, ...loads.map((load) => load.end)),
    unbounded,
    zeroTimeUnit: scenarios.filter(zeroTimeUnit).map((scenario) => scenario.name),
  };
}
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
