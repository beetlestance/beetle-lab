/**
 * Decision 070: four limits on the medians the aggregate already computes, each a pass or
 * fail on its own, per architecture. A median the harness could not compute (null) never
 * passes: it is `unknown`, and the verdict fails with it.
 */
export const mebibyte = 1024 * 1024;
export const limits = [
  { id: 'duration', measure: 'median engine wall, product/bare - 1', unit: 'percent', limit: 10 },
  { id: 'start-to-result', measure: 'median turnaround, product - bare', unit: 'ms', limit: 10000 },
  { id: 'k6-cpu', measure: 'median engine CPU, product/bare', unit: 'ratio', limit: 2.3 },
  { id: 'k6-memory', measure: 'median product engine peak memory', unit: 'bytes', limit: 128 * mebibyte },
] as const;
export type LimitId = (typeof limits)[number]['id'];

/** The release the limits were set from: decision 070's medians, ranges over both architectures. */
export const baseline = {
  release: '3.0.0',
  qualificationRuns: [50078897681, 50115989847],
  medians: {
    duration: '+5-7%',
    'start-to-result': '+5-8 s',
    'k6-cpu': '4.5-5.6 against 2.3-2.8 CPU-s',
    'k6-memory': '95-96 against 18 MiB',
  },
} as const;

/** The medians the limits read; each is null when fewer than half of the pairs had a value. */
export interface LimitInputs {
  readonly engineWallPercent: number | null;
  readonly turnaroundAdditionalMs: number | null;
  readonly engineCpuPercent: number | null;
  readonly productEnginePeakMemoryBytes: number | null;
}
export type LimitStatus = 'met' | 'missed' | 'unknown';

/** Floating-point slack only: 11000/10000 - 1 is 10.000000000000009 percent, which is +10%. */
function within(measured: number, limit: number) {
  return measured - limit <= 1e-9 * Math.max(1, Math.abs(limit));
}

function measuredValue(id: LimitId, inputs: LimitInputs): number | null {
  switch (id) {
    case 'duration':
      return inputs.engineWallPercent;
    case 'start-to-result':
      return inputs.turnaroundAdditionalMs;
    case 'k6-cpu':
      return inputs.engineCpuPercent === null ? null : 1 + inputs.engineCpuPercent / 100;
    case 'k6-memory':
      return inputs.productEnginePeakMemoryBytes;
  }
}

export function verdict(inputs: LimitInputs) {
  const rows = limits.map((row) => {
    const measured = measuredValue(row.id, inputs);
    const status: LimitStatus = measured === null ? 'unknown' : within(measured, row.limit) ? 'met' : 'missed';
    return { id: row.id, unit: row.unit, limit: row.limit, measured, status };
  });
  const notMet = rows.filter((row) => row.status !== 'met').map((row) => row.id);
  return { passed: notMet.length === 0, notMet, limits: rows };
}
export type Verdict = ReturnType<typeof verdict>;
