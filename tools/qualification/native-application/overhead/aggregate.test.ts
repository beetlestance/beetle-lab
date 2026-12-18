import { expect, it } from 'vitest';
import { median, overhead, pairCount, pairs, percent, spread } from './aggregate.js';
import { trials } from './trials-fixture.js';
it('uses six alternating pairs after one warm-up per mode', () => {
  expect(pairCount).toBe(6);
  const rows = pairs(trials());
  expect(rows.map((row) => row.indices)).toEqual([
    [2, 3],
    [4, 5],
    [6, 7],
    [8, 9],
    [10, 11],
    [12, 13],
  ]);
  expect(rows.filter((row) => row.product.index < row.bare.index)).toHaveLength(3);
});
it('reports the median of pair ratios, so one noisy pair does not move it', () => {
  const noisy = overhead(trials((pair) => (pair === 0 ? 13000 : 11000)));
  expect(noisy.engineWall.additionalPercent).toEqual({
    pairs: 6,
    median: expect.closeTo(10),
    min: expect.closeTo(10),
    max: expect.closeTo(30),
  });
  expect(noisy.engineWall.additional?.median).toBe(1000);
  expect(noisy.engineWallSumPercent).toBeCloseTo(13.33, 2);
  expect(noisy.engineCpu.additionalPercent?.median).toBeCloseTo(20);
  expect(noisy.turnaround.additional?.median).toBe(8000);
  expect(noisy.controlCpu.additional?.median).toBe(800);
  expect(noisy).toMatchObject({ target: { decision: '070' }, gate: false });
});
it('keeps unknown samples unknown and drops a metric below half of the pairs', () => {
  const rows = trials().map((trial) => (trial.index > 5 ? { ...trial, engineCpuMs: null } : trial));
  expect(overhead(rows).engineCpu.additionalPercent).toBeNull();
  const few = trials().map((trial) => (trial.index > 7 ? { ...trial, engineCpuMs: null } : trial));
  expect(overhead(few).engineCpu.additionalPercent?.pairs).toBe(3);
  expect(overhead(few).pairs[5]!.engineCpuPercent).toBeNull();
});
it('refuses a changed order or index', () => {
  const swapped = trials();
  swapped[2] = { ...swapped[2]!, mode: 'product' };
  expect(() => pairs(swapped)).toThrow();
  expect(() => pairs(trials().slice(1))).toThrow();
});
it('computes medians and ratios without inventing values', () => {
  expect(median([3, 1, 2])).toBe(2);
  expect(median([4, 1, 3, 2])).toBe(2.5);
  expect(() => median([])).toThrow();
  expect(percent(110, 100)).toBeCloseTo(10);
  expect(percent(null, 100)).toBeNull();
  expect(percent(1, 0)).toBeNull();
  expect(spread([null, null, null, null, 1, 2])).toBeNull();
});
