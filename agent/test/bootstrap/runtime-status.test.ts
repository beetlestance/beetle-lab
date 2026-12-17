import { expect, it } from 'vitest';
import { runtimeStatus, sensorStatus } from '../../src/bootstrap/runtime-status.js';
import type { PublishedObservation } from '../../src/observation/index.js';
import { now, observation } from '../admission/fixtures.js';

const scheduler = { running: true, closed: false, outstanding: 0, lastError: null };
function publisher(frame: PublishedObservation | null, ready = true) {
  return {
    status: () => ({ ready, running: true, closed: false, failed: false, sampling: false, publishing: false, lastKnownAt: now }),
    snapshot: () => frame,
  };
}
const frame = (value = observation(now)): PublishedObservation => ({ sampleStartedAtMs: now, expiresAtMs: now + 1000, observation: value });

it('shows the published idle and thermal readings, and null when absent, unknown or closed', () => {
  const warm = observation(now);
  warm.thermal = { source: 'sysfs-thermal', observedAt: now, celsius: 55 };
  expect(sensorStatus(publisher(frame(warm)))).toEqual({ idle: true, thermalCelsius: 55 });
  const plain = observation(now);
  delete plain.idle;
  expect(sensorStatus(publisher(frame(plain)))).toEqual({ idle: null, thermalCelsius: null });
  expect(sensorStatus(publisher(frame({ ...warm, status: 'unknown' })))).toEqual({ idle: null, thermalCelsius: null });
  expect(sensorStatus(publisher(null))).toEqual({ idle: null, thermalCelsius: null });
  expect(sensorStatus(undefined)).toEqual({ idle: null, thermalCelsius: null });
  const parts = { closed: false, publisher: publisher(frame(warm)), guard: undefined, retainedActors: 2, scheduler, wallNow: () => now };
  expect(runtimeStatus({ ...parts, closed: true })).toMatchObject({
    ready: false,
    sensors: { idle: null, thermalCelsius: null },
    observation: { known: false, ageMs: null },
  });
  expect(runtimeStatus(parts)).toEqual({
    ready: true, closed: false, retainedActors: 2, scheduler, sensors: { idle: true, thermalCelsius: 55 },
    guard: { watched: 0, ready: false, oldestScanAgeMs: null },
    observation: { known: true, ageMs: 0 },
  });
});

it('ages the published observation and reads the guard, dropping both once closed', () => {
  const guardStatus = { ready: true, running: true, closed: false, watched: 3, oldestScanAgeMs: 420 };
  const guard = { status: () => guardStatus };
  const parts = { closed: false, publisher: publisher(frame()), guard, retainedActors: 0, scheduler, wallNow: () => now + 750 };
  expect(runtimeStatus(parts)).toMatchObject({
    guard: { watched: 3, ready: true, oldestScanAgeMs: 420 },
    observation: { known: true, ageMs: 750 },
  });
  expect(runtimeStatus({ ...parts, wallNow: () => now - 5 }).observation).toEqual({ known: true, ageMs: 0 });
  expect(runtimeStatus({ ...parts, publisher: publisher(frame({ ...observation(now), status: 'unknown' })) }).observation)
    .toEqual({ known: false, ageMs: null });
  expect(runtimeStatus({ ...parts, closed: true }).guard).toEqual({ watched: 0, ready: false, oldestScanAgeMs: null });
});
