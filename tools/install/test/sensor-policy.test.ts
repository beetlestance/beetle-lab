import { afterEach, expect, it, vi } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { fixture } from './fixtures.js';
import { provisionFreshInstallation } from '../index.js';
import { ProvisionError } from '../types.js';
import { changeSensorPolicy } from '../sensors/index.js';
import type { SensorPolicyChange } from '../sensors/index.js';
import { sensorChange } from '../sensors/arguments.js';
import { configurationStatePath } from '../src/configuration.js';
import { loadAgentConfiguration } from '../../../agent/src/bootstrap/index.js';

const f = fixture();
const ids = ['00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000b2'] as const;
const third = '00000000-0000-4000-8000-0000000000b3';
afterEach(() => vi.restoreAllMocks());

async function setup() {
  const e = await f.setup();
  const installed = await provisionFreshInstallation(e.request, e.context);
  const context = () => ({ ...e.context, deadline: performance.now() + 30000 });
  const change = (change: SensorPolicyChange, operationId: string, now = () => 1_700_000_000_000) =>
    changeSensorPolicy({ request: e.request, change, operationId, now }, context());
  const selector = () => readFile(configurationStatePath(e.root), 'utf8').then((text) => JSON.parse(text));
  const agent = async () => {
    const loaded = await loadAgentConfiguration({ BEETLE_AGENT_CONFIG_FILE: installed.paths.agent }, f.worker());
    try {
      return loaded.runtime;
    } finally {
      await loaded.close();
    }
  };
  return { ...e, installed, change, selector, agent };
}
async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ProvisionError) return error.code;
    throw error;
  }
  return 'resolved';
}

it('decodes the two sensor flags and leaves every other flag to the capacity decoder', () => {
  expect(sensorChange('--require-sensors', 'idle,thermal')).toEqual({ kind: 'required', requiredSensors: ['idle', 'thermal'] });
  expect(sensorChange('--require-sensors', 'none')).toEqual({ kind: 'required', requiredSensors: [] });
  expect(sensorChange('--thermal-max-celsius', '85')).toEqual({ kind: 'thermal', maximumCelsius: 85 });
  expect(sensorChange('--thermal-max-celsius', 'none')).toEqual({ kind: 'thermal', maximumCelsius: null });
  expect(sensorChange('--memory-mib', '1024')).toBeUndefined();
  for (const [flag, value] of [
    ['--require-sensors', 'idle,idle'],
    ['--require-sensors', 'gpu'],
    ['--require-sensors', ''],
    ['--thermal-max-celsius', '0'],
    ['--thermal-max-celsius', '151'],
    ['--thermal-max-celsius', '80.5'],
    ['--thermal-max-celsius', undefined],
  ])
    expect(() => sensorChange(flag, value)).toThrow(ProvisionError);
});

it('records the sensor policy in the selector only, which the agent then reads in place of the request policy', async () => {
  const e = await setup();
  const before = await e.agent();
  expect(before.configuration).toMatchObject({ requiredSensors: [] });
  expect(before.configuration).not.toHaveProperty('thermal');
  const agentFile = await readFile(e.installed.paths.agent);
  const baseline = await readFile(e.installed.paths.receipt);
  expect(await e.change({ kind: 'required', requiredSensors: ['thermal', 'idle'] }, ids[0])).toMatchObject({
    status: 'changed', requiredSensors: ['idle', 'thermal'], maximumCelsius: null,
  });
  expect(await e.change({ kind: 'thermal', maximumCelsius: 85 }, ids[1])).toMatchObject({ status: 'changed', maximumCelsius: 85 });
  const selector = await e.selector();
  expect(selector).toMatchObject({ version: 3, phase: 'ready' });
  expect(selector.sensors).toEqual({
    version: 1, operationId: ids[1], requiredSensors: ['idle', 'thermal'],
    thermal: { maximumCelsius: 85, configuredAt: 1_700_000_000_000 },
  });
  // Only the selector changed: the agent configuration and the baseline receipt keep every byte.
  expect(await readFile(e.installed.paths.agent)).toEqual(agentFile);
  expect(await readFile(e.installed.paths.receipt)).toEqual(baseline);
  const after = await e.agent();
  expect(after.configuration).toMatchObject({
    requiredSensors: ['idle', 'thermal'],
    thermal: { maximumCelsius: 85, source: 'setup-sensor-policy', configuredAt: 1_700_000_000_000 },
  });
  // The same policy again writes nothing, whichever operation ID asks.
  const written = await readFile(configurationStatePath(e.root));
  expect(await e.change({ kind: 'thermal', maximumCelsius: 85 }, ids[1], () => 1)).toMatchObject({ status: 'unchanged' });
  expect(await e.change({ kind: 'required', requiredSensors: ['idle', 'thermal'] }, third)).toMatchObject({ status: 'unchanged' });
  expect(await readFile(configurationStatePath(e.root))).toEqual(written);
});

it('keeps the thermal time when only the required sensors change, and removes the field at the request policy', async () => {
  const e = await setup();
  await e.change({ kind: 'thermal', maximumCelsius: 70 }, ids[0], () => 5);
  await e.change({ kind: 'required', requiredSensors: ['idle'] }, ids[1], () => 9);
  expect((await e.selector()).sensors).toMatchObject({ requiredSensors: ['idle'], thermal: { maximumCelsius: 70, configuredAt: 5 } });
  await e.change({ kind: 'thermal', maximumCelsius: null }, third);
  expect((await e.selector()).sensors).toMatchObject({ requiredSensors: ['idle'], thermal: null });
  await e.change({ kind: 'required', requiredSensors: [] }, ids[0]);
  expect(Object.hasOwn(await e.selector(), 'sensors')).toBe(false);
  expect((await e.agent()).configuration).toMatchObject({ requiredSensors: [] });
});

it('refuses bad input, an upgrade fence, an older selector and a malformed field without writing', async () => {
  const e = await setup();
  expect(await code(e.change({ kind: 'required', requiredSensors: ['gpu' as 'idle'] }, ids[0]))).toBe('invalid_input');
  expect(await code(e.change({ kind: 'thermal', maximumCelsius: 500 }, ids[0]))).toBe('invalid_input');
  expect(await code(e.change({ kind: 'thermal', maximumCelsius: 80 }, 'not-a-uuid'))).toBe('invalid_input');
  const path = configurationStatePath(e.root);
  const current = await e.selector();
  await writeFile(path, JSON.stringify({ ...current, version: 2 }), { mode: 0o600 });
  expect(await code(e.change({ kind: 'thermal', maximumCelsius: 80 }, ids[0]))).toBe('upgrade_required');
  await writeFile(path, JSON.stringify({ ...current, phase: 'reconfiguring' }), { mode: 0o600 });
  expect(await code(e.change({ kind: 'thermal', maximumCelsius: 80 }, ids[0]))).toBe('conflict');
  // A version 2 selector never carries the field; services refuse it rather than ignore it.
  const sensors = { version: 1, operationId: ids[0], requiredSensors: ['idle'], thermal: null };
  await writeFile(path, JSON.stringify({ ...current, version: 2, sensors }), { mode: 0o600 });
  await expect(e.agent()).rejects.toThrow();
  await writeFile(path, JSON.stringify({ ...current, sensors: { ...sensors, requiredSensors: ['thermal', 'idle'] } }), {
    mode: 0o600,
  });
  await expect(e.agent()).rejects.toThrow();
  expect(await code(e.change({ kind: 'thermal', maximumCelsius: 80 }, ids[0]))).toBe('recovery_required');
  await writeFile(path, JSON.stringify(current), { mode: 0o600 });
  expect((await e.agent()).configuration).toMatchObject({ requiredSensors: [] });
});
