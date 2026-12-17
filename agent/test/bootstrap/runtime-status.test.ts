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
  expect(runtimeStatus(true, publisher(frame(warm)), 0, scheduler)).toMatchObject({
    ready: false,
    sensors: { idle: null, thermalCelsius: null },
  });
  expect(runtimeStatus(false, publisher(frame(warm)), 2, scheduler)).toEqual({
    ready: true, closed: false, retainedActors: 2, scheduler, sensors: { idle: true, thermalCelsius: 55 },
  });
});
