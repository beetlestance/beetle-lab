import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BindingChangedError } from '../types.js';
import type { ArtefactStoreSettings } from '../../../app/src/bootstrap/store-binding.js';
import { FakeS3 } from '../../../app/test/object-store/fake-s3.js';
import { code, prepared, setup, snapshot } from './upgrade-fixture.js';

// Decision 044: `setup upgrade` of an S3-bound installation reads the store's marker before the
// leases and the fence; nothing is written when the store does not answer or has no marker.
let fake: FakeS3;
beforeEach(async () => {
  fake = await new FakeS3().start();
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'AKIDTEST');
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test-secret');
  for (const name of ['AWS_PROFILE', 'AWS_SESSION_TOKEN', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI'])
    vi.stubEnv(name, undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fake.stop();
});
const stores = (): ArtefactStoreSettings => ({
  kind: 's3',
  bucket: 'beetle',
  endpoint: fake.endpoint,
  region: 'us-east-1',
  prefix: 'lab',
  forcePathStyle: true,
});
const markerKey = 'beetle/lab/beetle-installation.json';

it('prepares an S3-bound installation once its store answers with this installation marker', async () => {
  const e = await setup({ stores: stores() });
  const reads = fake.count('GET', (key) => key === markerKey);
  expect(await prepared(e)).toMatchObject({ status: 'awaiting_activation' });
  expect(fake.count('GET', (key) => key === markerKey)).toBe(reads + 1);
  expect((await e.selector()).stores).toEqual({ artefacts: { ...stores(), installationId: e.installed.installationId } });
}, 60_000);

it('refuses store_unreachable before writing anything while the store does not answer', async () => {
  const e = await setup({ stores: stores() });
  const before = await snapshot(e.root);
  fake.fault = () => ({ status: 503, code: 'SlowDown' });
  expect(await code(prepared(e))).toBe('upgrade_blocked:store_unreachable');
  expect(await snapshot(e.root)).toEqual(before);
  fake.fault = () => undefined;
  expect(await e.run('status')).toMatchObject({ status: 'none' });
}, 60_000);

it('refuses binding_changed artefact_store when the store answers without this installation marker', async () => {
  const e = await setup({ stores: stores() });
  const before = await snapshot(e.root);
  fake.objects.delete(markerKey);
  const refused = await prepared(e).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(BindingChangedError);
  expect(refused).toMatchObject({ items: ['artefact_store'], cause: { reason: 'marker' } });
  expect(await snapshot(e.root)).toEqual(before);
}, 60_000);

it('makes no store call for a local installation', async () => {
  const e = await setup();
  expect(await prepared(e)).toMatchObject({ status: 'awaiting_activation' });
  expect(fake.log).toEqual([]);
}, 60_000);
