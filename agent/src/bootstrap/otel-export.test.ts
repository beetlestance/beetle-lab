import { expect, it } from 'vitest';
import { agentGauges, agentReadings } from './otel-export.js';

const scheduler = { running: true, closed: false, outstanding: 2, lastError: null };
const sensors = { idle: null, thermalCelsius: null };

it('maps the runtime status to declared gauges', () => {
  const readings = agentReadings({ ready: true, closed: false, retainedActors: 4, scheduler, sensors });
  expect(readings).toEqual([
    { name: 'beetle.agent.ready', value: 1 },
    { name: 'beetle.agent.actors.retained', value: 4 },
    { name: 'beetle.agent.scheduler.running', value: 1 },
    { name: 'beetle.agent.scheduler.outstanding', value: 2 },
  ]);
  const declared = new Set(agentGauges.map((gauge) => gauge.name));
  expect(readings.every((reading) => declared.has(reading.name))).toBe(true);
});

it('reports a closed runtime as not ready and names the last scheduler error', () => {
  const readings = agentReadings({
    ready: true,
    closed: true,
    retainedActors: 0,
    scheduler: { ...scheduler, running: false, lastError: 'drive' },
    sensors,
  });
  expect(readings).toContainEqual({ name: 'beetle.agent.ready', value: 0 });
  expect(readings).toContainEqual({ name: 'beetle.agent.scheduler.last_error', value: 1, attributes: { kind: 'drive' } });
});
