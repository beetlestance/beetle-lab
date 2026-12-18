import { expect, it } from 'vitest';
import type { AdmissionSnapshot, Reservation } from '../../src/admission/index.js';
import {
  agentCpuFits,
  decideAdmission,
  estimateCpu,
  AGENT_CPU_MILLIS,
  GUARD_WATCH_CPU_MILLIS,
  MAX_CONCURRENT_RUNS,
} from '../../src/admission/index.js';
import { candidate, configuration, job, now, observation, reservation } from '../disk-retention/fixtures.js';

// Decision 066: each run's CPU is estimated and admitted against the CPUs; 8 stays the upper bound.
const empty = { cleanupBytes: 0, replayBytes: 0, heldCount: 0, outputBytes: 0, stagingBytes: 0 };
const large = { cpuMillis: 1_000_000, memoryBytes: 1_000_000, pids: 10_000, outputBytes: 1_000_000, stagingBytes: 10_000_000_000 };
function snapshot(cpuMillis: number): AdmissionSnapshot {
  const config = configuration(); config.maxConcurrent = 64;
  config.pool = { ...large, cpuMillis }; config.perRun = { ...large };
  const sample = observation(); sample.capacity = { ...large }; sample.freeDiskBytes = 100_000_000_000;
  return { now, lastClock: now, configuration: config, observation: sample, reservations: [], queue: [] };
}
function run(id: number, cpuMillis: number) {
  const offer = job(id); offer.budget.cpuMillis = cpuMillis;
  return candidate(offer);
}
const charged = (...items: ReturnType<typeof run>[]): Reservation[] => items.map((item) => reservation({ ...item, order: 0 }));

it('estimates each run from its declared CPU limit plus one guard watch', () => {
  expect(estimateCpu(run(1, 750))).toEqual({ engineMillis: 750, agentMillis: GUARD_WATCH_CPU_MILLIS });
  // The guard share keeps eight watches within the agent service's one CPU (decision 063's measurement).
  expect(GUARD_WATCH_CPU_MILLIS * MAX_CONCURRENT_RUNS).toBeLessThanOrEqual(AGENT_CPU_MILLIS);
});
it('admits a run whose CPU fits beside the admitted runs and makes one that does not wait for CPU', () => {
  const s = snapshot(2000);
  s.reservations = charged(run(2, 1000));
  expect(decideAdmission(run(1, 1000), s, empty)).toEqual({ kind: 'admit' });
  expect(decideAdmission(run(1, 1250), s, empty)).toEqual({ kind: 'defer', reason: 'cpu_unavailable' });
  s.reservations = [];
  expect(decideAdmission(run(1, 1250), s, empty)).toEqual({ kind: 'admit' });
});
it('names CPU apart from memory and PIDs', () => {
  const s = snapshot(4000); s.configuration.pool.memoryBytes = 1500;
  s.reservations = charged(run(2, 1000));
  expect(decideAdmission(run(1, 1000), s, empty)).toEqual({ kind: 'defer', reason: 'budget_unavailable' });
});
it('refuses one more guard watch past the agent CPUs, counting recovered runs', () => {
  const seven = Array.from({ length: 7 }, (_, index) => run(index + 2, 100));
  expect(agentCpuFits(seven, run(1, 100))).toBe(true);
  expect(agentCpuFits(seven, run(1, 100), 7 * GUARD_WATCH_CPU_MILLIS)).toBe(false);
  expect(agentCpuFits([], run(1, 100), GUARD_WATCH_CPU_MILLIS - 1)).toBe(false);
});
it('keeps eight runs as the upper bound even when their CPU would fit', () => {
  const s = snapshot(1_000_000);
  s.reservations = charged(...Array.from({ length: 8 }, (_, index) => run(index + 2, 100)));
  expect(decideAdmission(run(1, 100), s, empty)).toEqual({ kind: 'defer', reason: 'concurrency' });
  s.reservations = s.reservations.slice(1);
  expect(decideAdmission(run(1, 100), s, empty)).toEqual({ kind: 'admit' });
});
