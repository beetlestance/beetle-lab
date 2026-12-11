import type { Run } from '@beetle/contracts/api';
import type { CpuLoad } from '../timeline/cpu-load.js';
import { BUCKET_MILLICORES } from '../timeline/cpu-load.js';

/** A rate within this share of the CPU budget counts as k6 running at its limit. */
export const AT_LIMIT = 0.9;
/** k6 counts as starved when it ran at its limit for at least this share of sampled time. */
export const STARVED_SHARE = 0.5;
/** Below this share of the budget k6 is idle (cooldown, a stuck stop), so the interval is left out. */
export const IDLE = 0.1;
/** Memory counts as tight at this share of the memory budget. */
export const TIGHT_MEMORY = 0.85;
const MIN_ACTIVE_MS = 10_000;

export interface RunnerPressure {
  cpuBudgetMillis: number;
  /** Sampled execute time with k6 doing work (above the idle share of its budget). */
  activeMs: number;
  /** Share of active time at the CPU limit; null when too little was sampled. */
  atLimitShare: number | null;
  /** Highest sampled rate, rounded down to the 50-millicore bucket. */
  peakMillicores: number | null;
  memoryBudgetBytes: number;
  peakMemoryBytes: number | null;
  cpuStarved: boolean;
  memoryTight: boolean;
}

/**
 * Whether the load generator itself, not the target, limited the run. A CPU-starved
 * k6 measures its own scheduling delay as request latency and drops iterations.
 */
export function runnerPressure(run: Run, cpu: CpuLoad, peakMemoryBytes: number | null): RunnerPressure {
  const { cpuMillis: cpuBudgetMillis, memoryBytes: memoryBudgetBytes } = run.budget;
  const rates = Object.entries(cpu.byRate).map(([key, ms]) => [Number(key), ms] as const);
  const limit = cpuBudgetMillis * AT_LIMIT;
  // A bucket is counted when any part of it reaches the limit, so 0.90-0.95 of a core counts at 1 CPU.
  const sum = (rows: (readonly [number, number])[]) => rows.reduce((total, [, ms]) => total + ms, 0);
  const atLimitMs = sum(rates.filter(([floor]) => floor + BUCKET_MILLICORES > limit));
  const activeMs = sum(rates.filter(([floor]) => floor >= cpuBudgetMillis * IDLE));
  const atLimitShare = activeMs >= MIN_ACTIVE_MS ? atLimitMs / activeMs : null;
  const memoryShare = peakMemoryBytes === null ? null : peakMemoryBytes / memoryBudgetBytes;
  return {
    cpuBudgetMillis,
    activeMs,
    atLimitShare,
    peakMillicores: rates.length === 0 ? null : Math.max(...rates.map(([floor]) => floor)),
    memoryBudgetBytes,
    peakMemoryBytes,
    cpuStarved: atLimitShare !== null && atLimitShare >= STARVED_SHARE,
    memoryTight: memoryShare !== null && memoryShare >= TIGHT_MEMORY && run.reason !== 'memory_limit',
  };
}

export function cores(millicores: number): string {
  const value = millicores / 1000;
  return `${Number.isInteger(value) ? value : value.toFixed(2)} CPU`;
}
