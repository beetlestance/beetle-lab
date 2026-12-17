import { expect, it } from 'vitest';
import type { CollectorTrial, DegradedTrial } from './aggregate.js';
import { comparison, degradedVerdict, modes, pairs } from './aggregate.js';
function trials(on = 10500, off = 10000): CollectorTrial[] {
  return modes.map((mode, index) => ({
    index,
    mode,
    engineWallMs: mode === 'on' ? on : off,
    turnaroundMs: (mode === 'on' ? on : off) + 2000,
    controlCpuMs: mode === 'on' ? 900 : 800,
  }));
}
it("uses telemetry's order: two warm-ups, then four balanced pairs", () => {
  expect(pairs(trials()).map((row) => row.indices)).toEqual([
    [2, 3],
    [4, 5],
    [6, 7],
    [8, 9],
  ]);
  expect(() => pairs(trials().slice(1))).toThrow();
});
it('gates engine wall and turnaround at 5% by sum ratio and reports control CPU only', () => {
  const met = comparison(trials(10400));
  expect(met.engineWall.additionalPercent).toBeCloseTo(4);
  expect(met.turnaround.additionalPercent).toBeCloseTo(400 / 120);
  expect(met).toMatchObject({ targetPercent: 5, targetMet: true });
  expect(met.controlCpu).toEqual({ additionalMsPerPair: [100, 100, 100, 100], reportOnly: true });
  const missed = comparison(trials(10550));
  expect(missed.engineWall.targetMet).toBe(false);
  expect(missed.turnaround.targetMet).toBe(true);
  expect(missed.targetMet).toBe(false);
  expect(missed.engineWall.pairs).toHaveLength(4);
});
it('excludes the warm-ups from the sums', () => {
  const rows = trials(10000);
  rows[0] = { ...rows[0]!, engineWallMs: 90000 };
  rows[1] = { ...rows[1]!, engineWallMs: 1000 };
  expect(comparison(rows).engineWall.additionalPercent).toBeCloseTo(0);
});
it('requires degraded runs within 5% of the slowest off run and reported losses', () => {
  const degraded = (overrides: Partial<DegradedTrial> = {}): DegradedTrial[] => [
    { case: 'paused', engineWallMs: 10400, turnaroundMs: 12000, failureLines: 1, dropLines: 1, ...overrides },
    { case: 'stopped', engineWallMs: 10000, turnaroundMs: 12000, failureLines: 1, dropLines: 0 },
  ];
  const passed = degradedVerdict(trials(), degraded());
  expect(passed.passed).toBe(true);
  expect(passed.limits.engineWallMs).toBeCloseTo(10500);
  const slow = degradedVerdict(trials(), degraded({ engineWallMs: 10600, turnaroundMs: 13000, dropLines: 0 }));
  expect(slow.cases[0]!.problems).toEqual(['engine-wall', 'turnaround', 'queue-not-bounded']);
  expect(degradedVerdict(trials(), degraded({ failureLines: 0 })).cases[0]!.problems).toEqual(['failure-unreported']);
  expect(() => degradedVerdict(trials(), degraded().slice(0, 1))).toThrow('Degraded trial missing');
});
