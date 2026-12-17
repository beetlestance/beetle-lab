import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { captureSensorPolicy, withSensorPolicy } from '@beetle/contracts/installation-generation';
import { IdleTracker, sysfsThermal } from '../../src/observation/sensors/index.js';
import { capacityPolicyDigest } from '../../src/bootstrap/capacity-observation.js';
import type { Catalog } from '../../src/catalog/index.js';
import { admissionFixture, configuration, now, observation } from './fixtures.js';

const f = admissionFixture();
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function zones(...millidegrees: number[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'beetle-sysfs-policy-'));
  roots.push(root);
  for (const [index, value] of millidegrees.entries()) {
    await mkdir(join(root, `thermal_zone${index}`));
    await writeFile(join(root, `thermal_zone${index}`, 'temp'), `${value}\n`);
  }
  return root;
}
/** Readings from the real producers, stamped like the observer stamps them. */
async function produced(at: number, busyShares: number[], root: string) {
  const idle = new IdleTracker();
  let reading = idle.update(4000, undefined, at);
  for (const share of busyShares) reading = idle.update(4000, Math.round(share * 4000), at);
  const celsius = await sysfsThermal(root)(new AbortController().signal);
  return { idle: reading, thermal: { source: 'sysfs-thermal', observedAt: at, celsius } };
}

it('defers preferIdle runs on a busy host and admits them once three quiet samples make it idle', async () => {
  const journal = await f.configured();
  const job = f.job();
  job.executionPolicy.preferIdle = true;
  await f.enqueue(journal, job);
  const busy = { ...observation(now + 1), ...(await produced(now + 1, [0.1, 0.1, 0.6], await zones(40_000))) };
  await journal.admission({ kind: 'observe', observation: busy });
  expect(await f.admit(journal, job, now + 1)).toEqual({ kind: 'defer', reason: 'runtime_busy' });
  const quiet = { ...observation(now + 2), ...(await produced(now + 2, [0.6, 0.1, 0.1, 0.1], await zones(40_000))) };
  await journal.admission({ kind: 'observe', observation: quiet });
  expect(await f.admit(journal, job, now + 2)).toMatchObject({ status: 'charged' });
});

it('with the sensor policy opted in, defers on a hot zone and on unmeasured sensors, then admits', async () => {
  const journal = await f.configured();
  const config = configuration();
  config.requiredSensors = ['idle', 'thermal'];
  config.thermal = { maximumCelsius: 80, source: 'setup-sensor-policy', configuredAt: now };
  await journal.admission({ kind: 'configure', configuration: config });
  const job = f.job();
  await f.enqueue(journal, job);
  const hot = { ...observation(now + 1), ...(await produced(now + 1, [0, 0, 0], await zones(45_000, 85_500))) };
  await journal.admission({ kind: 'observe', observation: hot });
  expect(await f.admit(journal, job, now + 1)).toEqual({ kind: 'defer', reason: 'thermal_busy' });
  const counting = { ...observation(now + 2), ...(await produced(now + 2, [0, 0], await zones(45_000))) };
  await journal.admission({ kind: 'observe', observation: counting });
  expect(await f.admit(journal, job, now + 2)).toEqual({ kind: 'defer', reason: 'idle_unknown' });
  const missing = { ...observation(now + 3), ...(await produced(now + 3, [0, 0, 0], join(tmpdir(), 'beetle-no-thermal'))) };
  await journal.admission({ kind: 'observe', observation: missing });
  expect(await f.admit(journal, job, now + 3)).toEqual({ kind: 'defer', reason: 'thermal_unknown' });
  const ready = { ...observation(now + 4), ...(await produced(now + 4, [0, 0, 0], await zones(45_000))) };
  await journal.admission({ kind: 'observe', observation: ready });
  expect(await f.admit(journal, job, now + 4)).toMatchObject({ status: 'charged' });
});

it('changes the capacity policy digest when the selector policy is applied', () => {
  const catalog = { engines: [] } as unknown as Catalog;
  const base = configuration();
  const policy = captureSensorPolicy({
    version: 1, operationId: '00000000-0000-4000-8000-0000000000e1', requiredSensors: ['thermal'],
    thermal: { maximumCelsius: 80, configuredAt: now },
  });
  const applied = withSensorPolicy(base, policy);
  expect(applied).toMatchObject({ requiredSensors: ['thermal'], thermal: { maximumCelsius: 80, source: 'setup-sensor-policy' } });
  expect(capacityPolicyDigest(applied, catalog)).not.toBe(capacityPolicyDigest(base, catalog));
});
