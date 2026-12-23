import type {
  Budget,
  InstallationValues,
  RunExecutionPolicy,
  ScopedOverrides,
  SettingsScope,
} from '@beetle/contracts/api';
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
}

export const HISTORY_RUNS = 3;
const MEMORY_FACTOR = 1.5;
const CPU_FACTOR = 1.25;
const CPU_STEP = 250;
const MEMORY_STEP = 64 * 2 ** 20;

const roundUp = (value: number, step: number) => Math.ceil(value / step) * step;

export interface RunSizing {
  budget: Pick<Budget, CapacityKey>;
  basis: 'requested' | 'isolated' | 'history' | 'no_history';
}

/**
 * Decision 036, amended: CPU and memory the request names are reserved as asked. Otherwise an
 * isolated run gets the whole cap, a parallel run with representative history its measured peak
 * plus headroom, and a parallel run without history the installation's run default. Never above
 * the cap or the per-run ceilings, never below one step.
 */
export function sizeRun(input: {
  capacity: OrganizationCapacity;
  ceilings: Pick<Budget, CapacityKey>;
  defaults: Pick<Budget, CapacityKey>;
  requested?: Partial<Pick<Budget, CapacityKey>> | undefined;
  policy: RunExecutionPolicy;
  history: readonly RunUsage[];
}): RunSizing {
  const limit = (key: CapacityKey) => Math.min(input.capacity[key], input.ceilings[key]);
  const whole = { cpuMillis: limit('cpuMillis'), memoryBytes: limit('memoryBytes') };
  const requested = input.requested ?? {};
  if (requested.cpuMillis !== undefined || requested.memoryBytes !== undefined) {
    const pick = (key: CapacityKey, step: number) =>
      Math.min(Math.max(step, requested[key] ?? input.defaults[key]), whole[key]);
    return {
      budget: { cpuMillis: pick('cpuMillis', CPU_STEP), memoryBytes: pick('memoryBytes', MEMORY_STEP) },
      basis: 'requested',
    };
  }
  if (input.policy.mode === 'isolated') return { budget: whole, basis: 'isolated' };
  const recent = input.history.slice(0, HISTORY_RUNS);
  const usable =
    recent.length > 0 &&
    recent[0]!.representative &&
    recent.every((run) => run.peakCpuMillis !== null && run.peakMemoryBytes !== null);
  if (!usable)
    return {
      budget: {
        cpuMillis: Math.min(input.defaults.cpuMillis, whole.cpuMillis),
        memoryBytes: Math.min(input.defaults.memoryBytes, whole.memoryBytes),
      },
      basis: 'no_history',
    };
  const peak = (pick: (run: RunUsage) => number | null) => Math.max(...recent.map((run) => pick(run) ?? 0));
  const cpu = roundUp(Math.max(CPU_STEP, peak((run) => run.peakCpuMillis) * CPU_FACTOR), CPU_STEP);
  const memory = roundUp(Math.max(MEMORY_STEP, peak((run) => run.peakMemoryBytes) * MEMORY_FACTOR), MEMORY_STEP);
  return {
    budget: { cpuMillis: Math.min(cpu, whole.cpuMillis), memoryBytes: Math.min(memory, whole.memoryBytes) },
    basis: 'history',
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
