import type { RunUsage } from './capacity.js';

/** One agent `resource.summary` as stored: cumulative CPU and the peak memory so far. */
export interface ResourceSample {
  phase: string;
  cpuMillis: number | null;
  peakMemoryBytes: number | null;
  lastSampleAt: string | null;
  reason: string | null;
}

const AT_LIMIT = 0.9;
const STARVED_SHARE = 0.5;
const IDLE = 0.1;
const MIN_ACTIVE_MS = 10_000;
const BUCKET = 50;
const BROKEN = new Set(['counter_reset', 'restarted', 'invalid']);

type Mark = { wall: number; cpu: number };
type Tally = { peakCpu: number | null; activeMs: number; limitMs: number };

function usableMark(sample: ResourceSample): Mark | null {
  const wall = sample.lastSampleAt === null ? Number.NaN : Date.parse(sample.lastSampleAt);
  if (sample.phase !== 'execute' || sample.cpuMillis === null || !Number.isFinite(wall)) return null;
  if (sample.reason !== null && BROKEN.has(sample.reason)) return null;
  return { wall, cpu: sample.cpuMillis };
}

function addInterval(tally: Tally, from: Mark, to: Mark, budget: number): void {
  if (to.wall <= from.wall || to.cpu < from.cpu) return;
  const span = to.wall - from.wall;
  const rate = ((to.cpu - from.cpu) / span) * 1000;
  const floor = Math.floor(rate / BUCKET) * BUCKET;
  if (floor < budget * IDLE) return;
  tally.activeMs += span;
  tally.peakCpu = Math.max(tally.peakCpu ?? 0, rate);
  if (floor + BUCKET > budget * AT_LIMIT) tally.limitMs += span;
}

/**
 * The same reading the result page shows (web runs/result/runner-pressure.ts): execute
 * intervals between consecutive usable samples, idle intervals left out, starved when k6
 * sat at its CPU budget for at least half of its active time.
 */
export function runUsage(
  samples: readonly ResourceSample[],
  budgetCpuMillis: number,
  memoryLimited: boolean,
): RunUsage {
  const tally: Tally = { peakCpu: null, activeMs: 0, limitMs: 0 };
  let last: Mark | null = null;
  let peakMemory: number | null = null;
  for (const sample of samples) {
    if (sample.peakMemoryBytes !== null) peakMemory = Math.max(peakMemory ?? 0, sample.peakMemoryBytes);
    const mark = usableMark(sample);
    if (last !== null && mark !== null) addInterval(tally, last, mark, budgetCpuMillis);
    last = mark;
  }
  const measured = tally.activeMs >= MIN_ACTIVE_MS;
  const starved = measured && tally.limitMs / tally.activeMs >= STARVED_SHARE;
  return {
    peakCpuMillis: measured && tally.peakCpu !== null ? Math.round(tally.peakCpu) : null,
    peakMemoryBytes: peakMemory,
    representative: !starved && !memoryLimited,
  };
}
