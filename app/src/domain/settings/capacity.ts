import type {
  Budget,
  InstallationValues,
  Run,
  RunExecutionPolicy,
  ScopedOverrides,
  SettingsScope,
} from '@beetle/contracts/api';
import { megabytesDown, megabytesUp } from '@beetle/contracts/run-plan';
import { field, positive, refuse } from './fields.js';

/** Decision 036: the CPU and memory one organisation's runs may hold together. */
export type CapacityKey = 'cpuMillis' | 'memoryBytes';
export const capacityKeys = ['cpuMillis', 'memoryBytes'] as const satisfies readonly CapacityKey[];
export type OrganizationCapacity = Record<CapacityKey, number>;
export type CapacityLeaf = { value: number; source: SettingsScope };
export type ResolvedCapacity = Record<CapacityKey, CapacityLeaf>;

type CapacityLayer = { scope: SettingsScope; overrides: ScopedOverrides };

/**
 * The installation pool is every organisation's default cap. Only the organisation
 * layer may override it; a workspace override is refused. A stored cap left above a
 * lowered pool counts as the pool, and applies again when the pool is raised.
 * `owned` names the leaves of the settings resource being read or patched.
 */
export function resolveCapacity(
  values: InstallationValues,
  layers: readonly CapacityLayer[],
  owned?: SettingsScope['kind'],
): ResolvedCapacity {
  const installation: SettingsScope = { kind: 'installation' };
  const result: ResolvedCapacity = {
    cpuMillis: { value: values.pool.cpuMillis, source: installation },
    memoryBytes: { value: values.pool.memoryBytes, source: installation },
  };
  for (const { scope, overrides } of layers) {
    const capacity = overrides.capacity;
    if (capacity === undefined) continue;
    const path = (key: CapacityKey) => (owned === scope.kind ? `/overrides/capacity/${key}` : undefined);
    for (const key of capacityKeys) {
      const value = capacity[key];
      if (value === undefined) continue;
      refuse(scope.kind === 'organization', field(path(key), 'out_of_range', 'format'));
      refuse(positive(value), field(path(key), 'out_of_range'));
      result[key] = { value: Math.min(value, values.pool[key]), source: scope };
    }
  }
  return result;
}

/** One finished run of the same suite, newest first, as measured by the agent. */
export interface RunUsage {
  /** Highest sampled k6 CPU rate in millicores while it was sending load. */
  peakCpuMillis: number | null;
  peakMemoryBytes: number | null;
  /** False when k6 ran short of CPU or hit its memory limit, so its use understates need. */
  representative: boolean;
  /** The revision that ran; a changed plan is not sized from its history alone. */
  revisionId?: string;
}

export const HISTORY_RUNS = 3;
const MEMORY_FACTOR = 1.5;
const CPU_FACTOR = 1.25;
const CPU_STEP = 250;
const MEMORY_STEP = 64 * 2 ** 20;

const roundUp = (value: number, step: number) => Math.ceil(value / step) * step;

type Source = NonNullable<Run['sizing']>['cpuMillis'];
export interface RunSizing {
  budget: Pick<Budget, CapacityKey>;
  sources: Record<CapacityKey, Source>;
  warnings: string[];
}
type Size = Pick<Budget, CapacityKey>;
type Sized = Pick<RunSizing, 'budget' | 'sources'>;
/** What the load plan asks for; null CPU when its rate has no bound. */
export interface PlanDemand {
  cpuMillis: number | null;
  memoryBytes: number;
}
interface SizeInput {
  capacity: OrganizationCapacity;
  ceilings: Size;
  defaults: Size;
  requested?: Partial<Size> | undefined;
  policy: RunExecutionPolicy;
  history: readonly RunUsage[];
  /** Absent keeps the sizing to history and defaults. */
  estimate?: PlanDemand;
  /** The last run had this revision, so its plan says what this one will use. */
  comparable?: boolean;
}

const STEPS: Size = { cpuMillis: CPU_STEP, memoryBytes: MEMORY_STEP };

/** The measured peak of the last runs with headroom; null when they do not tell. */
function fromHistory(history: readonly RunUsage[]): Size | null {
  const recent = history.slice(0, HISTORY_RUNS);
  const usable =
    recent.length > 0 &&
    recent[0]!.representative &&
    recent.every((run) => run.peakCpuMillis !== null && run.peakMemoryBytes !== null);
  if (!usable) return null;
  const peak = (pick: (run: RunUsage) => number | null) => Math.max(...recent.map((run) => pick(run) ?? 0));
  return {
    cpuMillis: roundUp(Math.max(CPU_STEP, peak((run) => run.peakCpuMillis) * CPU_FACTOR), CPU_STEP),
    memoryBytes: roundUp(Math.max(MEMORY_STEP, peak((run) => run.peakMemoryBytes) * MEMORY_FACTOR), MEMORY_STEP),
  };
}

/**
 * History of the same revision stands. A changed plan, or one without history, gets the larger of
 * what was measured (else the default) and what the plan asks for.
 */
function automatic(input: SizeInput): Sized {
  const measured = fromHistory(input.history);
  const floor = measured ?? input.defaults;
  const base: Source = measured ? 'history' : 'default';
  const budget = { ...floor };
  const sources: RunSizing['sources'] = { cpuMillis: base, memoryBytes: base };
  if (measured && input.comparable) return { budget, sources };
  for (const key of capacityKeys) {
    const asked = roundUp(input.estimate?.[key] ?? 0, STEPS[key]);
    if (asked <= floor[key]) continue;
    budget[key] = asked;
    sources[key] = 'estimated';
  }
  return { budget, sources };
}

function named(input: SizeInput, requested: Partial<Size>): Sized {
  const sized = automatic(input);
  for (const key of capacityKeys) {
    const value = requested[key];
    if (value === undefined) continue;
    sized.budget[key] = Math.max(STEPS[key], value);
    sized.sources[key] = 'requested';
  }
  return sized;
}

/** Nothing is refused for CPU or memory: a run gets what there is and says so. */
function shortfalls(sized: Sized, input: SizeInput, whole: Size): string[] {
  const warnings: string[] = [];
  if (sized.budget.cpuMillis > whole.cpuMillis && sized.sources.cpuMillis !== 'requested')
    warnings.push(`The plan may need ${sized.budget.cpuMillis} millicores; a run here gets ${whole.cpuMillis}`);
  if (sized.budget.memoryBytes > whole.memoryBytes && sized.sources.memoryBytes !== 'requested')
    warnings.push(
      `The plan may need ${megabytesUp(sized.budget.memoryBytes)} of memory; a run here gets ${megabytesDown(whole.memoryBytes)}`,
    );
  if (input.estimate?.cpuMillis === null && sized.sources.cpuMillis === 'default')
    warnings.push('A request without a wait has no highest rate, so the CPU is the default');
  return warnings;
}

/**
 * Decision 036, amended: CPU and memory the request names are reserved as asked. Otherwise an
 * isolated run gets the whole cap, and a parallel run is sized from the suite's last runs and its
 * load plan. Never above the cap or the per-run ceilings.
 */
export function sizeRun(input: SizeInput): RunSizing {
  const limit = (key: CapacityKey) => Math.min(input.capacity[key], input.ceilings[key]);
  const whole = { cpuMillis: limit('cpuMillis'), memoryBytes: limit('memoryBytes') };
  const requested = input.requested ?? {};
  const asked = requested.cpuMillis !== undefined || requested.memoryBytes !== undefined;
  if (!asked && input.policy.mode === 'isolated')
    return { budget: whole, sources: { cpuMillis: 'isolated', memoryBytes: 'isolated' }, warnings: [] };
  const sized = asked ? named(input, requested) : automatic(input);
  return {
    budget: {
      cpuMillis: Math.min(sized.budget.cpuMillis, whole.cpuMillis),
      memoryBytes: Math.min(sized.budget.memoryBytes, whole.memoryBytes),
    },
    sources: sized.sources,
    warnings: shortfalls(sized, input, whole),
  };
}

/** A request's processes, time and output; its CPU and memory go to `sizeRun` (decision 036, amended). */
export function requestLimits(budget: Partial<Budget> | undefined): Partial<Omit<Budget, CapacityKey>> {
  const limits: Partial<Omit<Budget, CapacityKey>> = {};
  if (budget?.pids !== undefined) limits.pids = budget.pids;
  if (budget?.timeoutMs !== undefined) limits.timeoutMs = budget.timeoutMs;
  if (budget?.outputBytes !== undefined) limits.outputBytes = budget.outputBytes;
  return limits;
}
