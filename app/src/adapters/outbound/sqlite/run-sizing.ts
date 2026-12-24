import type { RecordingChoice } from '@beetle/contracts/recordings';
import type { Budget, Run } from '@beetle/contracts/api';
import type { RunProblem } from '../../../domain/environments/index.js';
import {
  estimatePlan,
  megabytesDown,
  megabytesUp,
  planNeeds,
  sizeLimits,
  sizeOutput,
  sizeTimeout,
} from '@beetle/contracts/run-plan';
import type { PlanEstimate, SizedLimit } from '@beetle/contracts/run-plan';
import { sizeRun } from '../../../domain/settings/index.js';
import type { RunUsage } from '../../../domain/settings/index.js';
import { RunRefused } from './protocol.js';

type Config = Record<string, unknown>;
type Sizing = NonNullable<Run['sizing']>;
type Source = Sizing['outputBytes'];
export interface Allowed {
  readonly ceilings: Budget;
  readonly defaults: Budget;
  readonly outputBytes: number;
}

/** The most a run here may have: the per-run ceilings, and for output the shared pool too. */
export function allowedLimits(
  resolved: { readonly ceilings: Budget; readonly defaults: { readonly budget: Budget } },
  pool: { readonly outputBytes: number },
): Allowed {
  return {
    ceilings: resolved.ceilings,
    defaults: resolved.defaults.budget,
    outputBytes: Math.min(resolved.ceilings.outputBytes, pool.outputBytes),
  };
}
function limitsFor(
  config: Config,
  choice: RecordingChoice | undefined,
  requested: Partial<Budget> | undefined,
  allowed: Allowed,
) {
  return sizeLimits({
    config,
    choice,
    requested,
    defaults: allowed.defaults,
    allowed: { timeoutMs: allowed.ceilings.timeoutMs, outputBytes: allowed.outputBytes },
  });
}
/** What a start with these choices would be refused for, on size. */
export function sizeProblems(...input: Parameters<typeof limitsFor>): RunProblem[] {
  return limitsFor(...input).problems;
}

function estimate(config: Config): PlanEstimate {
  return estimatePlan(planNeeds(config), config.targetSampling !== undefined);
}
/** Refused before anything starts, with what is needed and what is allowed. */
function accept(...limits: SizedLimit[]): void {
  const problems = limits.flatMap((limit) => (limit.problem ? [limit.problem] : []));
  if (problems.length) throw new RunRefused(problems);
}
const warnings = (...lists: (string | undefined)[]) => lists.flatMap((item) => (item ? [item] : [])).slice(0, 4);

/** Decision 036, amended: every limit a new run reserves, from the request, the suite's runs and its load plan. */
export function sizeNewRun(input: {
  config: Config;
  choice: RecordingChoice | undefined;
  requested: Partial<Budget> | undefined;
  capacity: Parameters<typeof sizeRun>[0]['capacity'];
  allowed: Allowed;
  policy: Parameters<typeof sizeRun>[0]['policy'];
  history: readonly RunUsage[];
  revisionId: string;
}) {
  const { requested, allowed, config } = input;
  const { plan, time, output } = limitsFor(config, input.choice, requested, allowed);
  const capacity = sizeRun({
    capacity: input.capacity,
    ceilings: allowed.ceilings,
    defaults: allowed.defaults,
    requested,
    policy: input.policy,
    history: input.history,
    estimate: plan,
    comparable: input.history[0]?.revisionId === input.revisionId,
  });
  accept(time, output);
  const sizing: Sizing = {
    ...capacity.sources,
    timeoutMs: time.source,
    outputBytes: output.source,
    warnings: warnings(...capacity.warnings, time.warning, output.warning),
  };
  return { size: capacity.budget, timeoutMs: time.value, outputBytes: output.value, sizing };
}

/** A retry copies the earlier run's limits, so say which one a since lowered ceiling no longer allows. */
function requireStillAllowed(source: Run, allowed: Allowed): void {
  const problems: RunProblem[] = [];
  const over = (code: 'duration_limit' | 'output_limit', path: string, had: string, now: string) =>
    problems.push({ code, path, message: `The earlier run reserved ${had}; a run here may now have ${now}` });
  const seconds = (ms: number) => `${Math.ceil(ms / 1000)} s of time`;
  const { timeoutMs, outputBytes } = source.budget;
  const time = allowed.ceilings.timeoutMs;
  if (timeoutMs > time) over('duration_limit', '/budget/timeoutMs', seconds(timeoutMs), seconds(time));
  if (outputBytes > allowed.outputBytes)
    over(
      'output_limit',
      '/budget/outputBytes',
      `${megabytesUp(outputBytes)} of output`,
      megabytesDown(allowed.outputBytes),
    );
  if (problems.length) throw new RunRefused(problems);
}

/** A time or output figure sized again: never below the earlier run's, and left alone when it was asked for. */
function grown(before: Source | undefined, had: number, size: () => SizedLimit, added = 0) {
  if (before === 'requested') return null;
  const limit = size();
  accept(limit);
  return limit.value + added > had ? { value: limit.value + added, source: limit.source } : null;
}

/**
 * Decision 050 copies the source's budget. Time and output the request did not name are sized again,
 * never downwards, so running again does not repeat a stop for space.
 */
export function resizeRetry(source: Run, config: Config, allowed: Allowed): Pick<Run, 'budget' | 'sizing'> {
  requireStillAllowed(source, allowed);
  const plan = estimate(config);
  const before = source.sizing;
  const budget = { ...source.budget };
  const sizing: Sizing | undefined = before && { ...before };
  const { ceilings, defaults } = allowed;
  const apply = (key: 'timeoutMs' | 'outputBytes', result: ReturnType<typeof grown>) => {
    if (!result) return;
    budget[key] = result.value;
    if (sizing) sizing[key] = result.source;
  };
  const time = () => sizeTimeout(plan, undefined, defaults.timeoutMs, ceilings.timeoutMs);
  apply('timeoutMs', grown(before?.timeoutMs, budget.timeoutMs, time));
  const added = source.recordings?.addedOutputBytes ?? 0;
  const output = () => sizeOutput(plan, undefined, defaults.outputBytes, allowed.outputBytes, added);
  apply('outputBytes', grown(before?.outputBytes, budget.outputBytes, output, added));
  return { budget, ...(sizing ? { sizing } : {}) };
}
