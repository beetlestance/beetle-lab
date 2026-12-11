import { expect, it } from 'vitest';
import type { SettingsScope } from '@beetle/contracts/api';
import { resolveCapacity, runUsage, sizeRun } from '../../src/domain/settings/index.js';
import type { ResourceSample, RunUsage } from '../../src/domain/settings/index.js';
import { scope, settingsFixture, uuid } from './fixtures.js';

const MiB = 2 ** 20;
const values = settingsFixture().chain.installation.values;
const organization: SettingsScope = { kind: 'organization', organizationId: uuid(1) };

it('defaults every organisation to the installation pool and lets only the organisation lower it', () => {
  expect(resolveCapacity(values, [])).toEqual({
    cpuMillis: { value: 2000, source: { kind: 'installation' } },
    memoryBytes: { value: 2000, source: { kind: 'installation' } },
  });
  const lowered = resolveCapacity(values, [{ scope: organization, overrides: { capacity: { cpuMillis: 500 } } }]);
  expect(lowered.cpuMillis).toEqual({ value: 500, source: organization });
  expect(lowered.memoryBytes.value).toBe(2000);
});

function refusedPath(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as { fields?: { path: string }[] }).fields?.[0]?.path;
  }
  throw new Error('expected a refusal');
}

it('refuses a workspace cap, a zero cap and a cap above the pool instead of clamping', () => {
  expect(refusedPath(() => resolveCapacity(values, [{ scope, overrides: { capacity: { cpuMillis: 500 } } }], 'workspace')))
    .toBe('/overrides/capacity/cpuMillis');
  for (const memoryBytes of [0, 2001])
    expect(
      refusedPath(() =>
        resolveCapacity(values, [{ scope: organization, overrides: { capacity: { memoryBytes } } }], 'organization'),
      ),
    ).toBe('/overrides/capacity/memoryBytes');
});

const capacity = { cpuMillis: 4000, memoryBytes: 4096 * MiB };
const ceilings = { cpuMillis: 3000, memoryBytes: 8192 * MiB };
const usage = (cpu: number | null, memory: number | null, representative = true): RunUsage => ({
  peakCpuMillis: cpu,
  peakMemoryBytes: memory,
  representative,
});

it('gives isolated runs, and parallel runs without usable history, the whole cap within the ceilings', () => {
  const whole = { cpuMillis: 3000, memoryBytes: 4096 * MiB };
  const parallel = { mode: 'parallel' as const, preferIdle: false };
  expect(sizeRun({ capacity, ceilings, policy: { mode: 'isolated', preferIdle: false }, history: [usage(100, MiB)] }))
    .toEqual({ budget: whole, basis: 'isolated' });
  for (const history of [[], [usage(100, MiB, false)], [usage(100, MiB), usage(null, MiB)]])
    expect(sizeRun({ capacity, ceilings, policy: parallel, history })).toEqual({ budget: whole, basis: 'no_history' });
});

it('sizes a parallel run from the highest of its last three peaks with headroom, rounded up', () => {
  const history = [usage(900, 300 * MiB), usage(1500, 200 * MiB, false), usage(700, 100 * MiB), usage(2900, 3000 * MiB)];
  expect(sizeRun({ capacity, ceilings, policy: { mode: 'parallel', preferIdle: false }, history })).toEqual({
    budget: { cpuMillis: 2000, memoryBytes: 512 * MiB },
    basis: 'history',
  });
  const tiny = sizeRun({ capacity, ceilings, policy: { mode: 'parallel', preferIdle: true }, history: [usage(0, 1)] });
  expect(tiny.budget).toEqual({ cpuMillis: 250, memoryBytes: 64 * MiB });
});

const sample = (at: number, cpu: number | null, extra: Partial<ResourceSample> = {}): ResourceSample => ({
  phase: 'execute',
  cpuMillis: cpu,
  peakMemoryBytes: 10 * MiB,
  lastSampleAt: new Date(Date.UTC(2026, 0, 1) + at * 1000).toISOString(),
  reason: null,
  ...extra,
});

it('reads peak CPU rate and memory from cumulative samples and flags a starved run', () => {
  // 600 millicores for 20 s with a 1000 budget: active, never at the limit.
  const relaxed = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20].map((t) => sample(t, t * 600));
  expect(runUsage(relaxed, 1000, false)).toEqual({
    peakCpuMillis: 600,
    peakMemoryBytes: 10 * MiB,
    representative: true,
  });
  // 1000 millicores for 20 s: at the budget the whole active time.
  const starved = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20].map((t) => sample(t, t * 1000));
  expect(runUsage(starved, 1000, false).representative).toBe(false);
  expect(runUsage(relaxed, 1000, true).representative).toBe(false);
});

it('ignores samples outside execute and breaks the interval chain on a counter reset', () => {
  const steady = [0, 2, 4, 6, 8, 10, 12].map((t) => sample(t, t * 600));
  const samples = [
    ...steady,
    sample(14, 99_999, { reason: 'counter_reset' }),
    sample(16, 101_199),
    sample(18, 999_999, { phase: 'collect' }),
    sample(20, 1_001_199),
  ];
  expect(runUsage(samples, 1000, false).peakCpuMillis).toBe(600);
  expect(runUsage([], 1000, false)).toEqual({ peakCpuMillis: null, peakMemoryBytes: null, representative: true });
});
