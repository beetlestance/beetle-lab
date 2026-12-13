import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeS3 } from '../object-store/fake-s3.js';
import { environment, INSTALLATION } from '../object-store/fixture.js';
import { writeS3InstallationMarker } from '../../src/adapters/outbound/object-store/index.js';
import { openObjectStoreHealth } from '../../src/bootstrap/object-store-health.js';
import type { ObjectStoreHealth } from '../../src/bootstrap/object-store-health.js';
import { s3StoreConfig } from '../../src/bootstrap/store-binding.js';
import type { ArtefactStoreBinding } from '../../src/bootstrap/store-binding.js';
import { OutputByteError } from '../../src/ports/output-bytes.js';

// Decision 044: every start probes the bound store's marker; an unreachable store is a stall, a
// missing or foreign marker is `binding_changed`.
let fake: FakeS3; const opened: ObjectStoreHealth[] = [];
beforeEach(async () => { fake = await new FakeS3().start(); });
afterEach(async () => { await Promise.all(opened.splice(0).map((health) => health.close())); await fake.stop(); });
const timing = { probeTimeoutMs: 500, reachableMs: 200, unreachableMs: 100 };
const seam = { environment };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean, ms = 5000): Promise<void> {
  const end = performance.now() + ms;
  while (!condition()) { if (performance.now() > end) throw new Error('Condition not reached'); await wait(10); }
}
function binding(endpoint = fake.endpoint, prefix: string | null = 'lab'): ArtefactStoreBinding {
  return { kind: 's3', bucket: 'beetle', endpoint, region: 'us-east-1', prefix, forcePathStyle: true, installationId: INSTALLATION };
}
async function marker(value = binding()) { await writeS3InstallationMarker(s3StoreConfig(value), { timeoutMs: 5000, seam }); }
async function open(value = binding(), onLost = vi.fn()) {
  const store = await openObjectStoreHealth(value, onLost, { seam, timing });
  opened.push(store.health);
  return { ...store, onLost };
}

it('starts reachable with this installation marker and reports no stall', async () => {
  await marker();
  const { health, output } = await open();
  expect(health.state()).toBe('reachable'); expect(health.stall()).toBeNull();
  expect(health.status()).toMatchObject({ artefacts: 'reachable' }); expect(typeof health.status().checkedAtMs).toBe('number');
  expect(output).toMatchObject({ kind: 's3', config: { bucket: 'beetle', prefix: 'lab', endpoint: fake.endpoint, forcePathStyle: true } });
});

it('starts with the stall when the store does not answer, then clears it once it does', async () => {
  await marker();
  fake.fault = () => ({ status: 503, code: 'SlowDown' });
  const { health, onLost } = await open();
  expect(health.state()).toBe('unreachable'); expect(health.stall()).toBe('object_store_unreachable');
  fake.fault = () => undefined;
  await until(() => health.state() === 'reachable'); expect(onLost).not.toHaveBeenCalled();
});

it('bounds a probe that hangs and reports it unreachable', async () => {
  await marker();
  fake.fault = () => ({ hang: true });
  const started = performance.now();
  const { health } = await open();
  expect(performance.now() - started).toBeLessThan(3000); expect(health.state()).toBe('unreachable');
});

it.each([
  ['absent', async () => undefined],
  ['another installation', async () => { await writeS3InstallationMarker({ ...s3StoreConfig(binding()), installationId: '00000000-0000-4000-8000-000000000091' }, { timeoutMs: 5000, seam }); }],
])('refuses to start with binding_changed when the marker is %s', async (_name, prepare) => {
  await prepare();
  await expect(openObjectStoreHealth(binding(), vi.fn(), { seam, timing })).rejects.toMatchObject({ code: 'binding_changed', reason: 'marker' });
});

it('refuses settings the client cannot use as invalid_input', async () => {
  const dotted = { ...binding(), bucket: 'dotted.bucket', forcePathStyle: false };
  await expect(openObjectStoreHealth(dotted, vi.fn(), { seam, timing })).rejects.toMatchObject({ code: 'invalid_input' });
});

it('reports a marker lost while serving once, and keeps the stall visible', async () => {
  await marker();
  const { health, onLost } = await open();
  fake.objects.delete('beetle/lab/beetle-installation.json');
  await until(() => onLost.mock.calls.length > 0);
  expect(onLost.mock.calls[0]![0]).toMatchObject({ code: 'binding_changed', reason: 'marker' });
  expect(health.stall()).toBe('object_store_unreachable');
  await wait(400); expect(onLost).toHaveBeenCalledTimes(1);
});

it('marks the store unreachable on an unavailable job and lets the next probe decide', async () => {
  await marker();
  const { health } = await open(binding(), vi.fn());
  health.observe(new OutputByteError('integrity'));
  expect(health.state()).toBe('reachable');
  health.observe(new OutputByteError('unavailable'));
  expect(health.stall()).toBe('object_store_unreachable');
  await until(() => health.state() === 'reachable');
  health.observe(new OutputByteError('unavailable')); fake.fault = () => ({ status: 500 });
  await wait(300); expect(health.state()).toBe('unreachable');
  health.observe(); expect(health.state()).toBe('reachable');
});

it('waits for a probe in flight on close and probes no more', async () => {
  await marker();
  const { health } = await open();
  fake.fault = () => ({ hang: true });
  await until(() => fake.log.some((entry) => entry.status === 0), 2000);
  await health.close(); opened.splice(opened.indexOf(health), 1);
  const count = fake.log.length; await wait(400); expect(fake.log.length).toBe(count);
});
