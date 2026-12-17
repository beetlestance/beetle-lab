import { expect, it } from 'vitest';
import { captureSensorPolicy, recordedSensorPolicy, withSensorPolicy } from '../src/installation-generation/index.js';

const operationId = '00000000-0000-4000-8000-0000000000d1';
const policy = { version: 1, operationId, requiredSensors: ['idle', 'thermal'], thermal: { maximumCelsius: 85, configuredAt: 7 } };

it('captures a sorted, unique policy with an optional whole-degree thermal limit', () => {
  expect(captureSensorPolicy(policy)).toEqual(policy);
  expect(captureSensorPolicy({ ...policy, requiredSensors: [], thermal: null })).toMatchObject({ thermal: null });
  for (const bad of [
    { ...policy, requiredSensors: ['thermal', 'idle'] },
    { ...policy, requiredSensors: ['idle', 'idle'] },
    { ...policy, requiredSensors: ['gpu'] },
    { ...policy, version: 2 },
    { ...policy, operationId: 'not-a-uuid' },
    { ...policy, thermal: { maximumCelsius: 0, configuredAt: 7 } },
    { ...policy, thermal: { maximumCelsius: 80.5, configuredAt: 7 } },
    { ...policy, thermal: { maximumCelsius: 80, configuredAt: -1 } },
    { ...policy, thermal: { maximumCelsius: 80 } },
    { ...policy, extra: true },
  ])
    expect(() => captureSensorPolicy(bad)).toThrow();
});

it('reads the field only from a version 3 selector and refuses it elsewhere', () => {
  expect(recordedSensorPolicy({ version: 3 })).toBeUndefined();
  expect(recordedSensorPolicy(undefined)).toBeUndefined();
  expect(recordedSensorPolicy({ version: 3, sensors: policy })).toEqual(policy);
  expect(() => recordedSensorPolicy({ version: 2, sensors: policy })).toThrow();
  expect(() => recordedSensorPolicy({ version: 3, sensors: { ...policy, thermal: 'hot' } })).toThrow();
});

it('replaces the request policy in the agent configuration, removing a limit the policy does not set', () => {
  const configuration = { maxConcurrent: 2, requiredSensors: [] as string[], thermal: { maximumCelsius: 60, source: 'request', configuredAt: 1 } };
  expect(withSensorPolicy(configuration, captureSensorPolicy(policy))).toEqual({
    maxConcurrent: 2, requiredSensors: ['idle', 'thermal'],
    thermal: { maximumCelsius: 85, source: 'setup-sensor-policy', configuredAt: 7 },
  });
  expect(withSensorPolicy(configuration, captureSensorPolicy({ ...policy, requiredSensors: ['idle'], thermal: null }))).toEqual({
    maxConcurrent: 2, requiredSensors: ['idle'],
  });
});
