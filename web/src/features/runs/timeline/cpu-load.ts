import type { RunEventPage } from '@beetle/contracts/api';

type Summary = Extract<RunEventPage['items'][number], { kind: 'resource.summary' }>;

/**
 * Execute-phase CPU use of the engine container, folded from the agent's cumulative
 * docker-stats CPU counter. Constant space: sampled wall time per 50-millicore rate
 * bucket, so a long run or pruned rows never grow it.
 */
export interface CpuLoad {
  last: { wallMs: number; cpuMs: number } | null;
  measuredMs: number;
  /** Bucket floor in millicores -> sampled wall milliseconds spent at that rate. */
  byRate: Record<string, number>;
}

export const BUCKET_MILLICORES = 50;
const MAX_BUCKET = 1_000_000;

export function emptyCpuLoad(): CpuLoad {
  return { last: null, measuredMs: 0, byRate: {} };
}

function sampleOf(event: Summary): { wallMs: number; cpuMs: number } | null {
  const { cpuMillis, lastSampleAt, reason } = event.payload;
  if (event.phase !== 'execute' || cpuMillis === null || lastSampleAt === null) return null;
  if (reason === 'counter_reset' || reason === 'restarted' || reason === 'invalid') return null;
  const wallMs = Date.parse(lastSampleAt);
  return Number.isFinite(wallMs) ? { wallMs, cpuMs: cpuMillis } : null;
}

/** One interval per consecutive pair of usable execute samples; anything else breaks the chain. */
export function foldCpu(load: CpuLoad, event: Summary): CpuLoad {
  const sample = sampleOf(event);
  if (!sample) return { ...load, last: null };
  const last = load.last;
  if (!last || sample.wallMs <= last.wallMs || sample.cpuMs < last.cpuMs) return { ...load, last: sample };
  const wall = sample.wallMs - last.wallMs;
  const millicores = ((sample.cpuMs - last.cpuMs) / wall) * 1000;
  const bucket = Math.min(MAX_BUCKET, Math.floor(millicores / BUCKET_MILLICORES) * BUCKET_MILLICORES);
  const key = String(bucket);
  return {
    last: sample,
    measuredMs: load.measuredMs + wall,
    byRate: { ...load.byRate, [key]: (load.byRate[key] ?? 0) + wall },
  };
}
