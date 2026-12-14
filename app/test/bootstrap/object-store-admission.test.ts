import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiOperations } from '@beetle/contracts/api';
import { apiRoutePath } from '../../src/adapters/inbound/http/api-route.js';
import { writeS3InstallationMarker } from '../../src/adapters/outbound/object-store/index.js';
import { objectStoreRefusals } from '../../src/bootstrap/storage-admission.js';
import { s3StoreConfig } from '../../src/bootstrap/store-binding.js';
import type { ArtefactStoreBinding } from '../../src/bootstrap/store-binding.js';
import { settingsFixture } from '../storage/fixture.js';
import { options as exportOptions } from '../exports/fixture.js';
import { FakeS3 } from '../object-store/fake-s3.js';
import { environment } from '../object-store/fixture.js';
import { savedSuite, value } from './run-fixture.js';
import { drainFixture, session } from './upgrade-drain-fixture.js';

// Decision 044: an external artefact store that does not answer keeps /healthz at 503 with the stall
// `object_store_unreachable` and refuses new runs, exports and retention applies with the
// retryable 503 `storage_unavailable`; reads, uploads and cancellation go on. Nothing exits for it.
// Decision 051: the unauthenticated capacity read names it from the same status read.
const fixture = drainFixture();
let fake: FakeS3;
beforeEach(async () => {
  fake = await new FakeS3().start();
  for (const [name, setting] of Object.entries(environment.env)) vi.stubEnv(name, setting);
  for (const name of ['AWS_PROFILE', 'AWS_SESSION_TOKEN', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI'])
    vi.stubEnv(name, undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fake.stop();
});
const operation = (name: string) => apiOperations.find((item) => item.name === name)!;
const route = (name: string) => `${operation(name).method} ${apiRoutePath(operation(name).path)}`;
function binding(): ArtefactStoreBinding {
  const installationId = exportOptions().installation!.id;
  return { kind: 's3', bucket: 'beetle', endpoint: fake.endpoint, region: 'us-east-1', prefix: 'lab', forcePathStyle: true, installationId };
}
const budget = () => settingsFixture().chain.installation.values.runDefaults.budget;

it('refuses exactly the operations whose outputs go to the store; uploads stay local', () => {
  const names = ['createRun', 'retryRun', 'createExport', 'createRunExport', 'applyWorkspaceRetention'];
  expect(objectStoreRefusals).toEqual(new Set(names.map(route)));
});

it('serves with the stall while the store is down, refuses new runs with nothing written, and reopens once it answers', async () => {
  await writeS3InstallationMarker(s3StoreConfig(binding()), { timeoutMs: 5000, seam: { environment } });
  fake.fault = () => ({ status: 503, code: 'SlowDown' });
  const opened = await fixture.open({ artefactStore: binding() });
  const api = (await session(opened.app)).api;
  const health = await opened.app.server.inject({ url: '/healthz' });
  expect([health.statusCode, health.json()]).toMatchObject([503, { status: 'unavailable', storage: 'ready', stall: 'object_store_unreachable' }]);
  const ready = await opened.app.server.inject({ url: '/health/ready' });
  expect([ready.statusCode, ready.json()]).toEqual([503, { status: 'not_ready', reason: 'object_store_unreachable' }]);
  expect(value(await api.getInstallationStatus({})).storeStatus).toMatchObject({ artefacts: 'unreachable' });
  expect(value(await api.getInstallationStatus({})).storageStall).toBeUndefined();
  const capacity = async () => (await opened.app.server.inject({ url: '/api/v2/capacity' })).json<{ accepting: boolean; reason: string | null }>();
  expect(await capacity()).toMatchObject({ accepting: false, reason: 'object_store_unreachable' });

  const saved = await savedSuite(api);
  const runBody = () => ({ scope: saved.scope, requestId: randomUUID(), revisionId: saved.pinned.id, engineProfile: 'standard', budget: budget(), executionPolicy: { mode: 'parallel' as const, preferIdle: false } });
  const refused = await api.createRun({ params: saved.params, body: runBody() });
  expect(refused.ok ? null : [refused.error.status, refused.error.protocol]).toMatchObject([503, { code: 'storage_unavailable', retryable: true }]);
  expect(value(await api.listRuns({ params: saved.params, query: { limit: 100 } })).items).toEqual([]);

  fake.fault = () => undefined;
  await vi.waitFor(async () => {
    expect((await opened.app.server.inject({ url: '/healthz' })).statusCode).toBe(200);
  }, { timeout: 10_000, interval: 200 });
  expect(value(await api.getInstallationStatus({})).storeStatus).toMatchObject({ artefacts: 'reachable' });
  expect((await capacity()).reason).not.toBe('object_store_unreachable');
  expect(value(await api.createRun({ params: saved.params, body: runBody() })).state).toBe('queued');
}, 20_000);

it('refuses to start against a store without this installation marker', async () => {
  await expect(fixture.open({ artefactStore: binding() })).rejects.toMatchObject({ code: 'binding_changed', reason: 'marker' });
});

it('leaves a local installation unchanged: no storeStatus and no store probe', async () => {
  const opened = await fixture.open();
  const api = (await session(opened.app)).api;
  expect(value(await api.getInstallationStatus({}))).not.toHaveProperty('storeStatus');
  expect((await opened.app.server.inject({ url: '/healthz' })).json()).not.toHaveProperty('stall');
  expect((await opened.app.server.inject({ url: '/api/v2/capacity' })).json()).not.toMatchObject({ reason: 'object_store_unreachable' });
  expect(fake.log).toEqual([]);
});
