import { describe, expect, it } from 'vitest';
import type { Run, RunEventPage } from '@beetle/contracts/api';
import { emptyCpuLoad, foldCpu, type CpuLoad } from '../timeline/cpu-load.js';
import { runnerPressure } from './runner-pressure.js';

type Summary = Extract<RunEventPage['items'][number], { kind: 'resource.summary' }>;
const start = Date.parse('2026-01-01T00:00:00Z');

function summary(seq: number, atMs: number, cpuMillis: number | null, extra: Partial<Summary> = {}): Summary {
  return {
    seq,
    kind: 'resource.summary',
    source: 'agent',
    phase: 'execute',
    observedAt: new Date(start + atMs + 500).toISOString(),
    payload: {
      scope: 'container',
      source: 'docker-stats',
      cpuMillis,
      peakMemoryBytes: 300 * 2 ** 20,
      peakPids: 32,
      outputBytes: null,
      enforcedControls: ['cpu', 'memory', 'pids'],
      lastSampleAt: new Date(start + atMs).toISOString(),
      samples: seq,
      missedSamples: 0,
      reason: null,
    },
    ...extra,
  } as Summary;
}

/** Five-second samples at a constant rate in millicores. */
function steady(millicores: number, intervals: number): CpuLoad {
  let load = emptyCpuLoad();
  for (let i = 0; i <= intervals; i += 1) load = foldCpu(load, summary(i + 1, i * 5000, (i * 5000 * millicores) / 1000));
  return load;
}

const run = (cpuMillis = 1000, memoryBytes = 512 * 2 ** 20, reason: Run['reason'] = null) =>
  ({ budget: { cpuMillis, memoryBytes, outputBytes: 1, pids: 128, timeoutMs: 1 }, reason }) as unknown as Run;

describe('foldCpu', () => {
  it('buckets each interval by its rate and adds its wall time', () => {
    const load = steady(1000, 4);
    expect(load.measuredMs).toBe(20_000);
    expect(load.byRate).toEqual({ '1000': 20_000 });
  });

  it('breaks the chain on a phase change, missing counter or reset, never inventing an interval', () => {
    let load = foldCpu(emptyCpuLoad(), summary(1, 0, 0));
    load = foldCpu(load, summary(2, 5000, 5000, { phase: 'collect' } as Partial<Summary>));
    load = foldCpu(load, summary(3, 10_000, null));
    load = foldCpu(load, summary(4, 15_000, 15_000));
    load = foldCpu(load, summary(5, 20_000, 1000));
    expect(load.measuredMs).toBe(0);
  });
});

describe('runnerPressure', () => {
  it('flags a k6 pinned at a one-CPU budget as starved', () => {
    const p = runnerPressure(run(), steady(995, 6), 510 * 2 ** 20);
    expect(p.atLimitShare).toBe(1);
    expect(p.cpuStarved).toBe(true);
    expect(p.memoryTight).toBe(true);
  });

  it('leaves a k6 at a fifth of its budget alone', () => {
    const p = runnerPressure(run(), steady(200, 20), 118 * 2 ** 20);
    expect(p.atLimitShare).toBe(0);
    expect(p.cpuStarved).toBe(false);
    expect(p.memoryTight).toBe(false);
  });

  it('judges against the budget, so the same use is fine with two CPUs', () => {
    expect(runnerPressure(run(2000), steady(995, 6), null).cpuStarved).toBe(false);
  });

  it('does not judge from under ten seconds of samples', () => {
    const p = runnerPressure(run(), steady(1000, 1), null);
    expect(p.atLimitShare).toBeNull();
    expect(p.cpuStarved).toBe(false);
  });

  it('leaves idle time out, so a stuck stop or cooldown does not hide starvation', () => {
    let load = steady(1000, 6);
    const last = load.last!;
    for (let i = 1; i <= 12; i += 1) load = foldCpu(load, summary(100 + i, last.wallMs - start + i * 5000, last.cpuMs + i * 10));
    const p = runnerPressure(run(), load, null);
    expect(p.activeMs).toBe(30_000);
    expect(p.cpuStarved).toBe(true);
  });

  it('leaves memory to the stop cause when the run hit the memory limit', () => {
    expect(runnerPressure(run(1000, 512 * 2 ** 20, 'memory_limit'), steady(200, 4), 511 * 2 ** 20).memoryTight).toBe(
      false,
    );
  });
});
