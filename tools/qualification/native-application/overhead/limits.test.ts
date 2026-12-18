import { expect, it } from 'vitest';
import { overhead, percent } from './aggregate.js';
import type { LimitInputs } from './limits.js';
import { mebibyte, verdict } from './limits.js';
import { trials } from './trials-fixture.js';
/** Well inside every limit, near the 3.0.0 medians. */
const inside: LimitInputs = {
  engineWallPercent: 6,
  turnaroundAdditionalMs: 6500,
  engineCpuPercent: 100,
  productEnginePeakMemoryBytes: 96 * mebibyte,
};
const statuses = (inputs: LimitInputs) => verdict(inputs).limits.map((row) => [row.id, row.status]);

it('passes when every median is inside its limit', () => {
  expect(verdict(inside)).toEqual({
    passed: true,
    notMet: [],
    limits: [
      { id: 'duration', unit: 'percent', limit: 10, measured: 6, status: 'met' },
      { id: 'start-to-result', unit: 'ms', limit: 10000, measured: 6500, status: 'met' },
      { id: 'k6-cpu', unit: 'ratio', limit: 2.3, measured: 2, status: 'met' },
      { id: 'k6-memory', unit: 'bytes', limit: 134217728, measured: 96 * mebibyte, status: 'met' },
    ],
  });
});
it.each([
  ['duration', { engineWallPercent: 10.01 }],
  ['start-to-result', { turnaroundAdditionalMs: 10001 }],
  ['k6-cpu', { engineCpuPercent: 130.01 }],
  ['k6-memory', { productEnginePeakMemoryBytes: 128 * mebibyte + 1 }],
] as const)('fails on %s alone and names only that limit', (id, change) => {
  const result = verdict({ ...inside, ...change });
  expect(result.passed).toBe(false);
  expect(result.notMet).toEqual([id]);
  expect(result.limits.find((row) => row.id === id)).toMatchObject({ status: 'missed' });
});
it('names every limit missed at once', () => {
  const result = verdict({
    engineWallPercent: 20,
    turnaroundAdditionalMs: 20000,
    engineCpuPercent: 200,
    productEnginePeakMemoryBytes: 256 * mebibyte,
  });
  expect(result.notMet).toEqual(['duration', 'start-to-result', 'k6-cpu', 'k6-memory']);
});
it('meets a limit exactly at its boundary, including ratios with floating-point error', () => {
  const exact = verdict({
    engineWallPercent: percent(11000, 10000),
    turnaroundAdditionalMs: 10000,
    engineCpuPercent: percent(2300, 1000),
    productEnginePeakMemoryBytes: 128 * mebibyte,
  });
  expect(percent(11000, 10000)).toBeGreaterThan(10);
  expect(exact.passed).toBe(true);
  expect(statuses({ ...inside, engineWallPercent: 10.000001 })[0]).toEqual(['duration', 'missed']);
  expect(statuses({ ...inside, engineCpuPercent: 130.000001 })[2]).toEqual(['k6-cpu', 'missed']);
});
it('never passes a limit whose median is unknown', () => {
  const result = verdict({ ...inside, productEnginePeakMemoryBytes: null, engineCpuPercent: null });
  expect(result.passed).toBe(false);
  expect(result.notMet).toEqual(['k6-cpu', 'k6-memory']);
  expect(result.limits[3]).toMatchObject({ measured: null, status: 'unknown' });
});
it('reads the medians the aggregate computes from the trials', () => {
  const fixture = overhead(trials());
  expect(fixture.target).toMatchObject({ decision: '070', baseline: { release: '3.0.0' } });
  expect(fixture.enginePeakMemory.product?.median).toBe(150e6);
  expect(fixture.verdict.limits.map((row) => row.measured)).toEqual([
    expect.closeTo(10),
    8000,
    expect.closeTo(1.2),
    150e6,
  ]);
  expect(fixture.verdict.notMet).toEqual(['k6-memory']);
  const lighter = trials().map((trial) => ({ ...trial, enginePeakMemoryBytes: 96 * mebibyte }));
  expect(overhead(lighter).verdict).toMatchObject({ passed: true, notMet: [] });
});
