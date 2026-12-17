import { expect, it } from 'vitest';
import type { AdmissionSnapshot, Reservation } from '../../src/admission/index.js';
import { decideAdmission, MAX_CONCURRENT_RUNS } from '../../src/admission/index.js';
import { candidate, configuration, job, now, observation, reservation } from '../disk-retention/fixtures.js';

// Decision 063: one agent runs at most eight at once, whatever maxConcurrent allows.
const empty = { cleanupBytes: 0, replayBytes: 0, heldCount: 0, outputBytes: 0, stagingBytes: 0 };
const large = { cpuMillis: 1_000_000, memoryBytes: 1_000_000, pids: 10_000, outputBytes: 1_000_000, stagingBytes: 10_000_000_000 };
function snapshot(maxConcurrent = 64): AdmissionSnapshot {
  const config = configuration(); config.maxConcurrent = maxConcurrent;
  config.pool = { ...large }; config.perRun = { ...large };
  const sample = observation(); sample.capacity = { ...large }; sample.freeDiskBytes = 100_000_000_000;
  return { now, lastClock: now, configuration: config, observation: sample, reservations: [], queue: [] };
}
function running(count: number, from = 2): Reservation[] {
  return Array.from({ length: count }, (_, index) => reservation({ ...candidate(job(from + index)), order: 0 }));
}
const next = () => candidate(job(1));

it('makes a ninth run wait with concurrency, then admits it once one of the eight finishes', () => {
  expect(MAX_CONCURRENT_RUNS).toBe(8);
  const s = snapshot(); s.reservations = running(7);
  expect(decideAdmission(next(), s, empty)).toEqual({ kind: 'admit' });
  s.reservations = running(8);
  expect(decideAdmission(next(), s, empty)).toEqual({ kind: 'defer', reason: 'concurrency' });
  const finished = s.reservations[0]!;
  s.reservations = [{ ...finished, status: 'released', launchClosed: true }, ...s.reservations.slice(1)];
  expect(decideAdmission(next(), s, empty)).toEqual({ kind: 'admit' });
});
it('keeps a lower configured maxConcurrent', () => {
  const s = snapshot(2); s.reservations = running(2);
  expect(decideAdmission(next(), s, empty)).toEqual({ kind: 'defer', reason: 'concurrency' });
  s.reservations = running(1);
  expect(decideAdmission(next(), s, empty)).toEqual({ kind: 'admit' });
});
it('counts recovered work past the cap and admits new work only once fewer than eight run', () => {
  // An earlier version could leave up to 64 charged; all of them still count here.
  const s = snapshot(); s.reservations = running(12);
  expect(decideAdmission(next(), s, empty)).toEqual({ kind: 'defer', reason: 'concurrency' });
  s.reservations = running(8);
  expect(decideAdmission(next(), s, empty)).toEqual({ kind: 'defer', reason: 'concurrency' });
  s.reservations = running(7);
  expect(decideAdmission(next(), s, empty)).toEqual({ kind: 'admit' });
});
