import { k6InputBytes } from '../engine-config/k6-inputs.js';
import { planLoad } from './load.js';

/** What a load plan asks of a run, read from its configuration before it starts (decision 036). */
export interface PlanNeeds {
  /** The longest the load can run: start times, stages and graceful stops included. */
  readonly boundMs: number;
  /** What it cannot finish before: the fixed-length scenarios. Iterations and ramp-until may end early. */
  readonly certainMs: number;
  /** Readiness, target sampling and cooldown around the load, at their configured worst. */
  readonly aroundMs: number;
  /** Null when a virtual-user scenario has a request without a wait, so the rate has no bound. */
  readonly peakRequestsPerSecond: number | null;
  /** Virtual users of all scenarios together. */
  readonly vus: number;
  readonly requests: number;
  readonly assertions: number;
  readonly inputBytes: number;
}

type Scenario = Record<string, unknown> & { executor: string };
const FIXED = ['constant-vus', 'constant-arrival-rate', 'ramping-vus', 'ramping-arrival-rate'];
const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;

function milliseconds(value: unknown): number {
  const match = /^(0|[1-9][0-9]{0,8})(ms|s|m|h)$/.exec(String(value));
  return match ? Number(match[1]) * UNITS[match[2] as keyof typeof UNITS] : 0;
}
const stages = (scenario: Scenario) => (scenario.stages ?? []) as { duration: string; target: number }[];

function certainMs(scenario: Scenario): number {
  const start = milliseconds(scenario.startTime);
  if (!FIXED.includes(scenario.executor)) return start;
  if (!scenario.stages) return start + milliseconds(scenario.duration);
  return start + stages(scenario).reduce((sum, stage) => sum + milliseconds(stage.duration), 0);
}

function virtualUsers(scenario: Scenario): number {
  if (scenario.maxVUs !== undefined) return Number(scenario.maxVUs);
  if (scenario.executor !== 'ramping-vus') return Number(scenario.vus);
  return Math.max(Number(scenario.startVUs), ...stages(scenario).map((stage) => stage.target));
}

export function planNeeds(config: Record<string, unknown>): PlanNeeds {
  const scenarios = (config.loadPlan as { scenarios: Scenario[] }).scenarios;
  const load = planLoad(config);
  const readiness = config.readiness as { wallBudgetMs?: number } | undefined;
  const sampling = config.targetSampling as { cooldownMs?: number } | undefined;
  const requests = config.requests as { assertions?: unknown[] }[];
  return {
    boundMs: load.durationMs,
    certainMs: Math.max(0, ...scenarios.map(certainMs)),
    aroundMs: (readiness?.wallBudgetMs ?? 0) + (sampling?.cooldownMs ?? 0),
    peakRequestsPerSecond: load.peakRequestsPerSecond,
    vus: scenarios.reduce((sum, scenario) => sum + virtualUsers(scenario), 0),
    requests: requests.length,
    assertions: requests.reduce((sum, request) => sum + (request.assertions?.length ?? 0), 0),
    inputBytes: k6InputBytes(config),
  };
}
