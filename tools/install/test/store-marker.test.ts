import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readdir, readFile } from 'node:fs/promises';
import { provisionFreshInstallation } from '../index.js';
import { installedRequest } from '../src/installed-request.js';
import { canonical } from '../src/capture.js';
import { configurationStatePath } from '../src/configuration.js';
import { fixture } from './fixtures.js';
import { artefactStoreSettings } from '../../../app/src/bootstrap/store-binding.js';
import type { ArtefactStoreSettings } from '../../../app/src/bootstrap/store-binding.js';
import { FakeS3 } from '../../../app/test/object-store/fake-s3.js';

// Decision 044: fresh setup with BEETLE_S3_* writes the store's marker object first, then records
// the binding in the selector; nothing local is written when the marker cannot be.
const f = fixture();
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
function settings(endpoint = fake.endpoint): ArtefactStoreSettings {
  return artefactStoreSettings({
    BEETLE_S3_BUCKET: 'beetle',
    BEETLE_S3_ENDPOINT: endpoint,
    BEETLE_S3_PREFIX: 'lab',
    BEETLE_S3_FORCE_PATH_STYLE: 'true',
  })!;
}
const markerKey = 'beetle/lab/beetle-installation.json';

it('writes the marker, records the binding, and an ordinary setup then accepts the same settings', async () => {
  const e = await f.setup();
  const stores = settings();
  const result = await provisionFreshInstallation(e.request, { ...e.context, stores });
  const marker = JSON.parse(fake.objects.get(markerKey)!.body.toString('utf8')) as unknown;
  expect(marker).toEqual({ format: 'beetle.installation.marker.v1', installationId: result.installationId });
  const selector = JSON.parse(await readFile(configurationStatePath(e.root), 'utf8')) as Record<string, unknown>;
  expect(selector.stores).toEqual({ artefacts: { ...stores, installationId: result.installationId } });
  const baseline = JSON.parse(await readFile(result.paths.installation, 'utf8')) as Record<string, unknown>;
  expect(Object.hasOwn(baseline, 'stores')).toBe(false);
  expect(canonical(await installedRequest(e.request, { ...e.context, stores }))).toBe(canonical(e.request));
  await expect(installedRequest(e.request, { ...e.context, stores: null })).rejects.toMatchObject({ code: 'binding_changed' });
});

it('leaves the home empty and the bucket untouched when the store cannot be reached', async () => {
  const e = await f.setup();
  fake.fault = () => ({ status: 503, code: 'SlowDown' });
  await expect(provisionFreshInstallation(e.request, { ...e.context, stores: settings() })).rejects.toMatchObject({ code: 'io' });
  expect(await readdir(e.root)).toEqual([]);
  expect(fake.objects.size).toBe(0);
});

it('refuses a prefix that already holds another installation marker as conflict', async () => {
  const e = await f.setup();
  await provisionFreshInstallation(e.request, { ...e.context, stores: settings() });
  const other = await f.setup();
  await expect(provisionFreshInstallation(other.request, { ...other.context, stores: settings() })).rejects.toMatchObject({ code: 'conflict' });
  expect(await readdir(other.root)).toEqual([]);
});

it('bounds a hanging store by the operation deadline', async () => {
  const e = await f.setup();
  fake.fault = () => ({ hang: true });
  const started = performance.now();
  const refusal = await provisionFreshInstallation(e.request, { ...e.context, stores: settings(), deadline: performance.now() + 1500 }).catch((error: unknown) => error);
  expect(refusal).toMatchObject({ code: expect.stringMatching(/^(io|deadline)$/) as unknown });
  expect(performance.now() - started).toBeLessThan(5000);
  expect(await readdir(e.root)).toEqual([]);
});
