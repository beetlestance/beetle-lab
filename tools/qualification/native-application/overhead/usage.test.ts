import { expect, it } from 'vitest';
import { controlTotal, controlUsage, engineUsage } from './usage.js';
const point = (at: number, cpuNanos: number, memoryBytes = 1000) => ({ at, cpuNanos, memoryBytes });
it('takes the largest cumulative engine reading and ignores a stopped container', () => {
  expect(engineUsage([point(0, 2e8), point(1000, 9e8, 3000), point(2000, 0, 0)])).toEqual({
    samples: 2,
    cpuMs: 900,
    peakMemoryBytes: 3000,
  });
  expect(engineUsage([point(0, 0)])).toBeNull();
  expect(engineUsage([])).toBeNull();
});
it('measures control CPU over the window and refuses a counter reset or a single point', () => {
  expect(controlUsage([point(0, 1e9), point(500, 1.1e9, 5000), point(1500, 1.5e9)])).toEqual({
    samples: 3,
    windowMs: 1500,
    cpuMs: 500,
    peakMemoryBytes: 5000,
  });
  expect(controlUsage([point(0, 2e9), point(1000, 1e9)])).toBeNull();
  expect(controlUsage([point(1000, 1e9), point(1000, 2e9)])).toBeNull();
  expect(controlUsage([point(0, 1e9)])).toBeNull();
});
it('sums control CPU only when every role is known', () => {
  const known = { samples: 2, windowMs: 1000, cpuMs: 10, peakMemoryBytes: 1 };
  expect(controlTotal([known, known, known])).toBe(30);
  expect(controlTotal([known, null, known])).toBeNull();
  expect(controlTotal([known, undefined])).toBeNull();
});
