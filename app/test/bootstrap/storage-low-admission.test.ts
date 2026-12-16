import Fastify from 'fastify';
import { afterEach, expect, it } from 'vitest';
import { apiOperations, INPUT_CHUNK_ROUTE } from '@beetle/contracts/api';
import { apiRoutePath } from '../../src/adapters/inbound/http/api-route.js';
import { DataRootHealth, METADATA_FLOOR_BYTES } from '../../src/bootstrap/data-root-health.js';
import type { DataRootLevel } from '../../src/bootstrap/data-root-health.js';
import {
  protectStorageLow,
  protectStorageStall,
  storageFloorRefusals,
  storageLowRefusals,
} from '../../src/bootstrap/storage-admission.js';
import { readinessRefusal, registerReadiness, registerStorageHealth } from '../../src/bootstrap/storage-health.js';
import { protectUpgrade } from '../../src/bootstrap/upgrade-fence.js';

// Decision 053: below the reserve tier new work is refused with the retryable 503
// `capacity_unavailable`; below the floor, metadata growth and upload chunks too. Reads,
// cancellation, deletion and retention stay open; readiness names it, /healthz does not.
const operation = (name: string) => apiOperations.find((item) => item.name === name)!;
const route = (name: string) => `${operation(name).method} ${apiRoutePath(operation(name).path)}`;
const MiB = 1024 * 1024;
const servers: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

it('refuses exactly the agreed operations in each tier', () => {
  const reserve = ['createRun', 'retryRun', 'createExport', 'createRunExport', 'createInput'];
  expect(storageLowRefusals).toEqual(new Set(reserve.map(route)));
  const floor = [...reserve, 'createSuite', 'createSuiteRevision', 'createFolder'].map(route);
  expect(storageFloorRefusals).toEqual(new Set([...floor, `PUT ${INPUT_CHUNK_ROUTE}`]));
  for (const open of [
    'applyWorkspaceRetention',
    'deleteWorkspace',
    'cancelRun',
    'sealInput',
    'openLocalBrowserSession',
  ])
    expect(storageFloorRefusals.has(route(open))).toBe(false);
});

it('places the tiers at the floor and at reserve plus floor, and unknown is never low', async () => {
  let available = 0;
  const disk = { sample: () => Promise.resolve({ total: 4096 * MiB, available }), close: () => Promise.resolve() };
  const health = new DataRootHealth(disk, 256 * MiB, { periodMs: 60_000, staleAfterMs: 60_000 });
  const level = async (bytes: number) => {
    available = bytes;
    await health.refresh();
    return health.level();
  };
  expect(METADATA_FLOOR_BYTES).toBe(256 * MiB);
  expect(health.level()).toBeNull();
  expect(await level(512 * MiB + 1)).toBeNull();
  expect(await level(512 * MiB)).toBe('reserve');
  expect(await level(256 * MiB + 1)).toBe('reserve');
  expect(await level(256 * MiB)).toBe('floor');
  expect(await level(0)).toBe('floor');
  await health.close();
});

function server(level: () => DataRootLevel | null, options: { fenced?: () => boolean; stalled?: () => boolean } = {}) {
  const app = Fastify();
  servers.push(app);
  app.setErrorHandler((error: { statusCode?: number; code?: string }, _request, reply) => {
    void reply.code(error.statusCode ?? 500).send({ code: error.code });
  });
  const fenced = options.fenced ?? (() => false);
  const stalled = () => (options.stalled?.() ? ('storage_stalled' as const) : null);
  protectUpgrade(app, fenced);
  protectStorageStall(app, stalled);
  protectStorageLow(app, level);
  for (const name of ['createRun', 'createSuite', 'cancelRun', 'listRuns', 'applyWorkspaceRetention']) {
    const { method, path } = operation(name);
    app.route({ method, url: apiRoutePath(path), handler: async () => ({ ok: true }) });
  }
  app.route({ method: 'PUT', url: INPUT_CHUNK_ROUTE, handler: async () => ({ ok: true }) });
  return app;
}
function url(name: string): { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string } {
  const { method, path } = operation(name);
  const filled = path.replace(/\{[^}]+\}/g, '00000000-0000-4000-8000-000000000000');
  return { method: method as 'GET', url: filled };
}
const chunk = {
  method: 'PUT' as const,
  url: INPUT_CHUNK_ROUTE.replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000000'),
};

it('reads the tier per request and refuses before the handler, after the fence and the stall', async () => {
  let level: DataRootLevel | null = 'reserve';
  let stalled = false;
  const app = server(() => level, { stalled: () => stalled });
  const status = async (request: { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string }) => {
    const reply = await app.inject(request.method === 'GET' ? request : { ...request, payload: {} });
    return [reply.statusCode, reply.json<{ code?: string }>().code ?? 'ok'];
  };
  expect(await status(url('createRun'))).toEqual([503, 'capacity_unavailable']);
  expect(await status(url('createSuite'))).toEqual([200, 'ok']);
  expect(await status(chunk)).toEqual([200, 'ok']);
  level = 'floor';
  expect(await status(url('createSuite'))).toEqual([503, 'capacity_unavailable']);
  expect(await status(chunk)).toEqual([503, 'capacity_unavailable']);
  for (const open of ['cancelRun', 'listRuns', 'applyWorkspaceRetention'])
    expect(await status(url(open))).toEqual([200, 'ok']);
  stalled = true;
  expect(await status(url('createRun'))).toEqual([503, 'storage_stalled']);
  stalled = false;
  level = null;
  expect(await status(url('createRun'))).toEqual([200, 'ok']);
  expect(await status(chunk)).toEqual([200, 'ok']);
});

it('makes readiness not ready with storage_low after the fence and before the store, and keeps /healthz at 200', async () => {
  let low: DataRootLevel | null = 'floor';
  let fenced = false;
  let store: 'object_store_unreachable' | null = 'object_store_unreachable';
  const app = Fastify();
  servers.push(app);
  registerStorageHealth(
    app,
    () => 'ready',
    undefined,
    () => null,
  );
  registerReadiness(
    app,
    () => 'ready',
    () => fenced,
    readinessRefusal({ stall: () => store }, () => low),
  );
  const ready = async () =>
    (await app.inject({ url: '/health/ready' })).json<{ status: string; reason: string | null }>();
  expect(await ready()).toEqual({ status: 'not_ready', reason: 'storage_low' });
  expect((await app.inject({ url: '/healthz' })).statusCode).toBe(200);
  fenced = true;
  expect(await ready()).toEqual({ status: 'not_ready', reason: 'upgrade_pending' });
  fenced = false;
  low = null;
  expect(await ready()).toEqual({ status: 'not_ready', reason: 'object_store_unreachable' });
  store = null;
  expect(await ready()).toEqual({ status: 'ready', reason: null });
});
