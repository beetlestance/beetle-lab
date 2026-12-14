import { afterEach, expect, it, vi } from 'vitest';
import { encodeJson } from '@beetle/contracts';
import { apiSchemas } from '@beetle/contracts/api';
import type { Run } from '@beetle/contracts/api';
import { deferred, otherId, runValue } from '../../application/runs/fixture.js';
import { fixture, host, origin } from './fixture.js';
import { createApiServer } from '../../../src/adapters/inbound/http/api-errors.js';
import { configureSchemaCompilers } from '../../../src/adapters/inbound/http/schema-compilers.js';
import { registerRunRoutes } from '../../../src/adapters/inbound/http/runs/index.js';
import { classifyMetadataError, explainMetadataError } from '../../../src/bootstrap/metadata-errors.js';
import { StorageError } from '../../../src/adapters/outbound/sqlite/index.js';
import type { ErrorCode } from '../../../src/adapters/outbound/sqlite/index.js';
import type { RunRetryStore } from '../../../src/ports/runs.js';

const fixtures: ReturnType<typeof fixture>[] = [];
function setup() { const value = fixture(); fixtures.push(value); return value; }
afterEach(async () => { await Promise.all(fixtures.splice(0).map(value => value.close())); });
const source = runValue().id;

it('creates the retry with fresh IDs and clock after the durable receipt settles', async () => {
  const f = setup(); const headers = await f.paired(); const held = deferred<Run>(); const entered = deferred<void>();
  const original = f.retry.getMockImplementation()!;
  f.retry.mockImplementationOnce(async (command) => { entered.resolve(); await held.promise; return original(command); });
  const body = { scope: f.body.scope, requestId: otherId }; let settled = false;
  const pending = f.server.inject({ method: 'POST', url: `${f.base}/${source}/retry`, headers, payload: body })
    .then(response => { settled = true; return response; });
  await entered.promise; expect(settled).toBe(false);
  held.resolve(runValue());
  const response = await pending;
  expect(response.statusCode).toBe(202);
  expect(response.json()).toMatchObject({ id: '00000000-0000-4000-8000-000000000007', retryOf: source, state: 'queued' });
  expect(f.retry).toHaveBeenCalledTimes(1);
  expect(f.retry.mock.calls[0]![0]).toMatchObject({ kind: 'retryRun', retryOf: source, request: body,
    id: '00000000-0000-4000-8000-000000000007', attemptId: '00000000-0000-4000-8000-000000000008',
    requestedAt: '2026-11-10T00:00:00.000Z' });
  expect(f.execute).not.toHaveBeenCalled();
});

it('refuses session failures, mismatched scope, inputs in the body and oversized bodies before the store', async () => {
  const f = setup(); const headers = await f.paired();
  const request = { scope: f.body.scope, requestId: otherId };
  for (const [denied, payload, status] of [
    [{ host, origin }, request, 401], [{ ...headers, 'x-beetle-csrf': '' }, request, 403],
    [headers, { ...request, scope: { ...request.scope, workspaceId: otherId } }, 404],
    [headers, { ...request, revisionId: runValue().revisionId }, 400],
    [headers, { ...request, budget: runValue().budget }, 400],
    [headers, { ...request, padding: 'x'.repeat(65536) }, 413],
  ] as const) {
    const response = await f.server.inject({ method: 'POST', url: `${f.base}/${source}/retry`, headers: denied, payload });
    expect(response.statusCode).toBe(status);
  }
  expect(f.retry).not.toHaveBeenCalled(); expect(f.newId).not.toHaveBeenCalled();
});

it('fails a store reply that is not a queued retry of the route Run instead of reporting success', async () => {
  const f = setup(); const headers = await f.paired();
  for (const value of [runValue(), { ...runValue(), retryOf: otherId }, { ...runValue(), retryOf: source, version: 2 }]) {
    f.retry.mockResolvedValueOnce(value);
    const response = await f.server.inject({ method: 'POST', url: `${f.base}/${source}/retry`, headers,
      payload: { scope: f.body.scope, requestId: otherId } });
    expect(response.statusCode).toBe(500);
  }
});

it('maps every retry refusal to its public code and fixed reason', async () => {
  const cases: [ErrorCode, number, string, string | undefined][] = [
    ['run_active', 409, 'conflict', 'active'], ['cleanup_in_progress', 409, 'conflict', 'cleanup_in_progress'],
    ['not_found', 404, 'not_found', undefined], ['conflict', 409, 'conflict', undefined],
    ['capacity_unavailable', 503, 'capacity_unavailable', undefined], ['queue_full', 503, 'storage_unavailable', undefined],
  ];
  for (const [storage, status, code, reason] of cases) {
    const server = createApiServer({ classify: classifyMetadataError, explain: explainMetadataError });
    configureSchemaCompilers(server, { schemas: apiSchemas, encodeJson });
    const retry = vi.fn<RunRetryStore['retry']>(async () => { throw new StorageError(storage); });
    registerRunRoutes(server, { store: { execute: vi.fn(), cancel: vi.fn(), setNote: vi.fn(), pin: vi.fn(), retry },
      reader: { getRun: vi.fn(), listRuns: vi.fn() }, newId: () => crypto.randomUUID(), now: () => '2026-11-10T00:00:00.000Z',
      digest: () => 'a'.repeat(64), authorize: async () => undefined });
    try {
      const scope = runValue().scope;
      const response = await server.inject({ method: 'POST', payload: { scope, requestId: otherId },
        url: `/api/v2/organizations/${scope.organizationId}/workspaces/${scope.workspaceId}/runs/${source}/retry` });
      expect([storage, response.statusCode]).toEqual([storage, status]);
      expect(response.json()).toMatchObject({ code });
      expect(response.json().reason).toBe(reason);
    } finally { await server.close(); }
  }
});
