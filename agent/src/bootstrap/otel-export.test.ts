import { expect, it } from 'vitest';
import { agentGauges, agentReadings } from './otel-export.js';

const scheduler = { running: true, closed: false, outstanding: 2, lastError: null };
const sensors = { idle: null, thermalCelsius: null };
const guard = { watched: 0, ready: true, oldestScanAgeMs: null };
const observation = { known: false, ageMs: null };
const base = { ready: true, closed: false, retainedActors: 4, scheduler, sensors, guard, observation };

it('maps the runtime status to declared gauges', () => {
  const readings = agentReadings(base);
  expect(readings).toEqual([
    { name: 'beetle.agent.ready', value: 1 },
    { name: 'beetle.agent.actors.retained', value: 4 },
    { name: 'beetle.agent.scheduler.running', value: 1 },
    { name: 'beetle.agent.scheduler.outstanding', value: 2 },
    { name: 'beetle.agent.guard.watched', value: 0 },
    { name: 'beetle.agent.guard.ready', value: 1 },
    { name: 'beetle.agent.observation.known', value: 0 },
  ]);
  const declared = new Set(agentGauges.map((gauge) => gauge.name));
  expect(readings.every((reading) => declared.has(reading.name))).toBe(true);
});

it('reports a closed runtime as not ready and names the last scheduler error', () => {
  const readings = agentReadings({ ...base, closed: true, scheduler: { ...scheduler, running: false, lastError: 'drive' } });
  expect(readings).toContainEqual({ name: 'beetle.agent.ready', value: 0 });
  expect(readings).toContainEqual({ name: 'beetle.agent.scheduler.last_error', value: 1, attributes: { kind: 'drive' } });
});

it('exports guard, observation and sensor readings in aggregate, and nothing for unknown ones', () => {
  const readings = agentReadings({
    ...base,
    guard: { watched: 3, ready: false, oldestScanAgeMs: 2400 },
    observation: { known: true, ageMs: 180 },
    sensors: { idle: false, thermalCelsius: 61.5 },
  });
  const value = (name: string) => readings.filter((reading) => reading.name === name).map((reading) => reading.value);
  expect(value('beetle.agent.guard.watched')).toEqual([3]);
  expect(value('beetle.agent.guard.ready')).toEqual([0]);
  expect(value('beetle.agent.guard.oldest_scan_age')).toEqual([2400]);
  expect(value('beetle.agent.observation.age')).toEqual([180]);
  expect(value('beetle.agent.observation.known')).toEqual([1]);
  expect(value('beetle.agent.sensor.idle')).toEqual([0]);
  expect(value('beetle.agent.sensor.thermal')).toEqual([61.5]);
  expect(value('beetle.agent.sensor.idle').length + agentReadings(base).filter((r) => r.name.startsWith('beetle.agent.sensor')).length).toBe(1);
  // No attribute names an attempt, organisation or run (decision 045).
  expect(readings.every((reading) => reading.attributes === undefined || Object.keys(reading.attributes).join() === 'kind')).toBe(true);
});
