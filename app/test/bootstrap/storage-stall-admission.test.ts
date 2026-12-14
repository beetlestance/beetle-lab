import { createHash, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { apiOperations } from '@beetle/contracts/api';
import { apiRoutePath } from '../../src/adapters/inbound/http/api-route.js';
import { nativePort } from '../../src/adapters/outbound/files/custody/index.js';
import { INPUT_STALL_MS } from '../../src/adapters/outbound/files/inputs/job.js';
import { storageStalls } from '../../src/adapters/outbound/files/custody/stalls.js';
import { protectStorageStall, storageStallRefusals } from '../../src/bootstrap/storage-admission.js';
import { registerReadiness } from '../../src/bootstrap/storage-health.js';
import { protectUpgrade } from '../../src/bootstrap/upgrade-fence.js';
import { settingsFixture } from '../storage/fixture.js';
import { savedSuite, value } from './run-fixture.js';
import { drainFixture, persisted, session } from './upgrade-drain-fixture.js';

// Decision 042, amended: while a file operation is stalled the backend refuses new work with the
// retryable 503 `storage_stalled` and reports not_ready; running work, reads and cancellation go on.
const fixture = drainFixture();
// Registered after the fixture so it runs first: a held sync is released before the app closes.
const releases: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const release of releases.splice(0)) release();
});
const operation = (name: string) => apiOperations.find((item) => item.name === name)!;
const route = (name: string) => `${operation(name).method} ${apiRoutePath(operation(name).path)}`;

it('refuses exactly the operations that admit new work onto storage', () => {
  const names = ['createRun', 'retryRun', 'createExport', 'createRunExport', 'createInput', 'applyWorkspaceRetention'];
  expect(storageStallRefusals).toEqual(new Set(names.map(route)));
});

it('reads the stall per request, after the upgrade fence, and readiness names the stall last', async () => {
  let stalled = true;
  let fenced = false;
  const server = Fastify();
  server.setErrorHandler((error: { statusCode?: number; code?: string }, _request, reply) => {
    void reply.code(error.statusCode ?? 500).send({ code: error.code });
  });
  protectUpgrade(server, () => fenced);
  protectStorageStall(server, () => (stalled ? 'storage_stalled' : null));
  registerReadiness(
    server,
    () => 'ready',
    () => fenced,
    () => (stalled ? 'storage_stalled' : null),
  );
  for (const name of ['createRun', 'cancelRun', 'listRuns']) {
    const { method, path } = operation(name);
    server.route({ method, url: apiRoutePath(path), handler: async () => ({ ok: true }) });
  }
  await server.ready();
  const call = (name: string) => {
    const url = operation(name).path.replace(/\{[A-Za-z]+\}/g, '00000000-0000-4000-8000-000000000001');
    return server.inject({ method: operation(name).method, url, ...(name === 'listRuns' ? {} : { payload: {} }) });
  };
  const ready = async () => (await server.inject({ url: '/health/ready' })).json() as unknown;
  try {
    expect([(await call('createRun')).statusCode, (await call('createRun')).json()]).toEqual([
      503,
      { code: 'storage_stalled' },
    ]);
    expect((await call('cancelRun')).statusCode).toBe(200);
    expect((await call('listRuns')).statusCode).toBe(200);
    expect(await ready()).toEqual({ status: 'not_ready', reason: 'storage_stalled' });
    fenced = true;
    expect((await call('createRun')).json()).toEqual({ code: 'upgrade_pending' });
    expect(await ready()).toEqual({ status: 'not_ready', reason: 'upgrade_pending' });
    fenced = false;
    stalled = false;
    expect((await call('createRun')).statusCode).toBe(200);
    expect(await ready()).toEqual({ status: 'ready', reason: null });
  } finally {
    await server.close();
  }
});

const budget = () => settingsFixture().chain.installation.values.runDefaults.budget;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}
/** The fault seam: the first file sync of upload staging is held until released. */
function holdFirstFileSync() {
  const gate = deferred();
  const entered = deferred();
  let held = false;
  const sync = nativePort.sync.bind(nativePort);
  vi.spyOn(nativePort, 'sync').mockImplementation(async (handle) => {
    if (!held && (await handle.stat()).isFile()) {
      held = true;
      entered.resolve();
      await gate.promise;
    }
    await sync(handle);
  });
  releases.push(gate.resolve);
  return { gate, entered };
}

it('stalls an upload sync: new runs, exports and uploads are refused with nothing written, running work continues, and release reopens admission', async () => {
  const opened = await fixture.open();
  const raw = await session(opened.app);
  const api = raw.api;
  const saved = await savedSuite(api);
  const base = `/api/v2/organizations/${saved.params.organizationId}/workspaces/${saved.params.workspaceId}`;
  const runBody = () => ({
    scope: saved.scope,
    requestId: randomUUID(),
    revisionId: saved.pinned.id,
    engineProfile: 'standard',
    budget: budget(),
    executionPolicy: { mode: 'parallel' as const, preferIdle: false },
  });
  const exportBody = () => ({
    ...runBody(),
    budget: { ...budget(), outputBytes: 300_000 },
    options: { scriptTimeoutMs: 180_000, maximumBuildBytes: 100_000 },
  });
  const bytes = Buffer.from('stalled,synthetic\n1,2\n');
  const inputBody = (name: string) => ({
    scope: saved.scope,
    requestId: randomUUID(),
    name,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  const running = value(await api.createRun({ params: saved.params, body: runBody() }));
  const cancelling = value(await api.createRun({ params: saved.params, body: runBody() }));
  const upload = await raw.json<{ id: string }>('POST', `${base}/inputs`, inputBody('Admitted before'), 201);

  // An admitted upload's chunk enters a file sync that does not return.
  const seam = holdFirstFileSync();
  const chunk = raw.send({
    method: 'PUT',
    url: `${base}/inputs/${upload.id}/chunks?offset=0`,
    payload: bytes,
    type: 'application/octet-stream',
  });
  await seam.entered.promise;
  // Move the monotonic clock past the staging bound; it never runs back (the session would refuse a rollback).
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => now() + INPUT_STALL_MS + 1_000);
  expect(storageStalls.stalled()).toBe('upload_staging');
  const notReady = await opened.app.server.inject({ url: '/health/ready' });
  expect([notReady.statusCode, notReady.json()]).toEqual([503, { status: 'not_ready', reason: 'storage_stalled' }]);
  expect(value(await api.getInstallationStatus({})).storageStall).toBe('storage_stalled');

  const before = await persisted(opened);
  const refusals = [
    await api.createRun({ params: saved.params, body: runBody() }),
    await api.createExport({ params: { ...saved.params, revisionId: saved.pinned.id }, body: exportBody() }),
    await api.createInput({ params: saved.params, body: inputBody('Refused during the stall') }),
  ];
  for (const refused of refusals)
    expect(refused.ok ? null : [refused.error.status, refused.error.protocol]).toMatchObject([
      503,
      { code: 'storage_stalled', message: 'Storage stalled', retryable: true },
    ]);
  // Nothing was created: no run, export or input row, no staged byte.
  expect(await persisted(opened)).toEqual(before);
  const listed = value(await api.listRuns({ params: saved.params, query: { limit: 100 } })).items.map((run) => run.id);
  expect(listed.sort()).toEqual([running.id, cancelling.id].sort());
  expect(value(await api.listExports({ params: saved.params, query: { limit: 100 } })).items).toEqual([]);
  expect(
    value(await api.listInputs({ params: saved.params, query: { limit: 100 } })).items.map((input) => input.id),
  ).toEqual([upload.id]);
  // Work admitted before the stall carries on: the run stays queued and uncancelled, and cancellation works.
  expect(value(await api.getRun({ params: { ...saved.params, runId: running.id } }))).toMatchObject({
    state: 'queued',
    cancellationRequested: false,
  });
  const cancelled = value(
    await api.cancelRun({
      params: { ...saved.params, runId: cancelling.id },
      body: { scope: saved.scope, requestId: randomUUID() },
    }),
  );
  expect(cancelled).toMatchObject({ state: 'cancelled', cancellationRequested: true });

  // The stalled sync returns: the held chunk lands, health recovers and admission reopens by itself.
  seam.gate.resolve();
  const landed = await chunk;
  expect([landed.statusCode, landed.json()]).toMatchObject([200, { offset: bytes.length, state: 'staging' }]);
  expect(storageStalls.stalled()).toBeNull();
  const ready = await opened.app.server.inject({ url: '/health/ready' });
  expect([ready.statusCode, ready.json()]).toEqual([200, { status: 'ready', reason: null }]);
  expect(value(await api.getInstallationStatus({})).storageStall).toBeUndefined();
  const reopened = value(await api.createRun({ params: saved.params, body: runBody() }));
  expect(reopened.state).toBe('queued');
  expect(value(await api.getRun({ params: { ...saved.params, runId: running.id } })).state).toBe('queued');
});
