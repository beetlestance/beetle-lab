import type { FastifyInstance } from 'fastify';
import { afterEach, expect, it } from 'vitest';
import { encodeJson } from '@beetle/contracts';
import { apiSchemas, validateApi } from '@beetle/contracts/api';
import type { ApiError } from '@beetle/contracts/api';
import { SemanticError } from '../../../domain/namespaces/index.js';
import { configureSchemaCompilers } from './schema-compilers.js';
import { registerApiOperation } from './api-route.js';
import { ApiFault, createApiServer } from './api-errors.js';
import type { ApiErrorOptions } from './api-errors.js';
import { InputByteError } from '../../../ports/input-bytes.js';
import { InputDependencyError } from '../../../ports/inputs.js';
import { NamespaceBlockedError } from '../../../ports/namespace-deletion.js';

const canary = 'SYNTHETIC_PRIVATE_EXCEPTION_CANARY';
const uuid = '00000000-0000-4000-8000-000000000001';
const servers: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => server.close())); });
function server(options: ApiErrorOptions = {}): FastifyInstance {
  const app = createApiServer({ ...options, bodyLimit: 1024 }); servers.push(app);
  configureSchemaCompilers(app, { schemas: apiSchemas, encodeJson });
  return app;
}
function check(status: number, body: string, expected: ApiError['code']): ApiError {
  expect(body).not.toContain(canary);
  const value = JSON.parse(body) as ApiError;
  expect(validateApi('ApiError', value).ok).toBe(true);
  expect(value.code).toBe(expected);
  expect(status).toBeGreaterThanOrEqual(400);
  return value;
}

it.each([
  ['malformed_request', 400], ['unpaired', 401], ['forbidden', 403], ['not_found', 404],
  ['conflict', 409], ['body_limit', 413], ['invalid_value', 422], ['capacity_unavailable', 503],
  ['storage_unavailable', 503], ['cursor_expired', 409], ['protected_dependency', 409], ['internal_error', 500], ['rate_limited', 429],
] as const)('maps %s to a fixed contract reply and fresh correlation ID', async (code, status) => {
  const app = server();
  app.get('/failure', async () => { throw new ApiFault(code); });
  const result = await app.inject({ url: '/failure', headers: { 'x-request-id': canary } });
  expect(result.statusCode).toBe(status);
  expect(result.headers['cache-control']).toBe('no-store');
  const value = check(result.statusCode, result.body, code);
  const again = await app.inject('/failure');
  expect(again.json().requestId).not.toBe(value.requestId);
});

it('names bounded delete blockers only after contract validation', async () => {
  const app = server();
  const item = { suiteId: uuid, suiteName: 'Checkout', revisionId: uuid, ordinal: 2, current: true };
  app.get('/blocked', async () => { throw new InputDependencyError({ total: 12, items: [item] }); });
  app.get('/invalid', async () => { throw new InputDependencyError({ total: 1, items: [{ ...item, suiteName: canary.repeat(40) }] }); });
  const blocked = await app.inject('/blocked'); expect(blocked.statusCode).toBe(409);
  expect(check(blocked.statusCode, blocked.body, 'protected_dependency').dependencies).toEqual({ total: 12, items: [item] });
  const invalid = await app.inject('/invalid'); expect(invalid.statusCode).toBe(409);
  expect(check(invalid.statusCode, invalid.body, 'protected_dependency').dependencies).toBeUndefined();
});

it('echoes namespace refusal reasons and only schema-valid blockers on a conflict', async () => {
  const app = server();
  const uploads = { total: 11, items: [{ id: uuid, name: 'rows.csv', state: 'staging' as const }] };
  const runs = { total: 0, items: [] }; const exports = { total: 0, items: [] };
  app.get('/busy', async () => { throw new NamespaceBlockedError('unfinished', { runs, exports, uploads }); });
  app.get('/full', async () => { throw new NamespaceBlockedError('not_empty', { contents: { folders: 1, suites: 2, inputs: 3 } }); });
  app.get('/invalid', async () => { throw new NamespaceBlockedError('active', { workspaces: { total: 1, items: [{ id: uuid, name: canary.repeat(40), suites: 0, runs: 0 }] } }); });
  const busy = check(...(await app.inject('/busy').then(r => [r.statusCode, r.body] as const)), 'conflict');
  expect(busy).toMatchObject({ reason: 'unfinished', blockers: { runs, exports, uploads } });
  expect(check(...(await app.inject('/full').then(r => [r.statusCode, r.body] as const)), 'conflict')).toMatchObject({ reason: 'not_empty', blockers: { contents: { folders: 1, suites: 2, inputs: 3 } } });
  const invalid = check(...(await app.inject('/invalid').then(r => [r.statusCode, r.body] as const)), 'conflict');
  expect(invalid.reason).toBe('active'); expect(invalid.blockers).toBeUndefined();
});

it('prevents caching failures that occur before auth route hooks can run', async () => {
  const app = server();
  for (const [method, url, status] of [
    ['OPTIONS', '/api/v2/auth/pair', 404], ['GET', '/api/v2/auth/%ZZ', 400],
  ] as const) {
    const result = await app.inject({ method, url });
    expect(result.statusCode).toBe(status);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(validateApi('ApiError', result.json()).ok).toBe(true);
  }
});

it('contains handler exceptions and maps concrete errors only through trusted composition', async () => {
  const app = server({ classify: error => error instanceof RangeError ? 'storage_unavailable' : undefined });
  app.get('/unexpected', async () => { throw new Error(canary); });
  app.get('/storage', async () => { throw new RangeError(canary); });
  app.get('/semantic', async () => { throw new SemanticError('conflict'); });
  for (const [url, code, status] of [
    ['/unexpected', 'internal_error', 500], ['/storage', 'storage_unavailable', 503], ['/semantic', 'conflict', 409],
  ] as const) {
    const result = await app.inject(url); expect(result.statusCode).toBe(status);
    check(result.statusCode, result.body, code);
  }
});

it('contains a broken classifier and refuses inherited/public code spoofing', async () => {
  const app = server({ classify: () => { throw new Error(canary); } });
  app.get('/broken', async () => { throw new Error(canary); });
  app.get('/spoof', async () => { throw Object.assign(new Error(canary), { code: 'not_found' }); });
  for (const url of ['/broken', '/spoof']) {
    const result = await app.inject(url); expect(result.statusCode).toBe(500);
    check(result.statusCode, result.body, 'internal_error');
  }
});

it.each([
  ['invalid_input', 'malformed_request', 400], ['busy', 'capacity_unavailable', 503],
  ['capacity_unavailable', 'capacity_unavailable', 503], ['closed', 'storage_unavailable', 503],
  ['cancelled', 'storage_unavailable', 503], ['custody_missing', 'storage_unavailable', 503],
  ['integrity', 'storage_unavailable', 503], ['io', 'storage_unavailable', 503], ['cleanup', 'storage_unavailable', 503],
] as const)('contains input %s errors without exposing custody details', async (reason, code, status) => {
  const app = server(); app.get('/failure', async () => { throw new InputByteError(reason); });
  const response = await app.inject('/failure'); expect(response.statusCode).toBe(status);
  check(response.statusCode, response.body, code);
});

it('rejects an unexpected input error code and bounds transport sockets/timeouts', async () => {
  const app = server();
  app.get('/failure', async () => {
    const error = new InputByteError('io'); Reflect.set(error, 'code', '__proto__'); throw error;
  });
  const response = await app.inject('/failure'); expect(response.statusCode).toBe(500);
  check(response.statusCode, response.body, 'internal_error');
  expect(app.server.maxConnections).toBe(64); expect(app.server.headersTimeout).toBe(5000);
  expect(app.server.requestTimeout).toBe(30_000); expect(app.initialConfig.connectionTimeout).toBe(30_000);
  expect(app.initialConfig.keepAliveTimeout).toBe(5000);
});

it('contains request/query/schema/body-size/parser/not-found and serializer failures', async () => {
  const app = server();
  registerApiOperation(app, 'createOrganization', async () => ({ id: uuid, name: canary,
    slug: 'example', version: 1, scope: { kind: 'installation' }, extra: canary }));
  registerApiOperation(app, 'listOrganizations', async () => ({ scope: { kind: 'installation' }, items: [], nextCursor: null }));
  const valid = { requestId: uuid, scope: { kind: 'installation' }, name: 'Example', slug: 'example' };
  const cases = [
    { method: 'POST' as const, url: '/api/v2/organizations', payload: { ...valid, extra: canary }, expected: 'malformed_request' },
    { method: 'POST' as const, url: '/api/v2/organizations', payload: { ...valid, name: canary.repeat(100) }, expected: 'body_limit' },
    { method: 'GET' as const, url: `/api/v2/organizations?limit=${canary}`, expected: 'malformed_request' },
    { method: 'GET' as const, url: `/${canary}`, expected: 'not_found' },
    { method: 'POST' as const, url: '/api/v2/organizations', payload: valid, expected: 'internal_error' },
  ] as const;
  for (const { expected, ...request } of cases) {
    const result = await app.inject(request); check(result.statusCode, result.body, expected);
  }
  const malformed = await app.inject({ method: 'POST', url: '/api/v2/organizations',
    payload: `{"${canary}":`, headers: { 'content-type': 'application/json' } });
  expect(malformed.statusCode).toBe(400); check(malformed.statusCode, malformed.body, 'malformed_request');
});

it.each([`/items/${canary}%ZZ`, `/items/${canary}${'x'.repeat(200)}`])(
  'contains pre-router URL errors without echoing %s', async url => {
    const app = server();
    app.get('/items/:id', async () => ({ ok: true }));
    const result = await app.inject(url);
    expect(result.statusCode).toBe(400);
    check(result.statusCode, result.body, 'malformed_request');
  },
);

it('maps a content-length mismatch to malformed request', async () => {
  const app = server();
  app.post('/body', async () => ({ ok: true }));
  const result = await app.inject({ method: 'POST', url: '/body', payload: '{}',
    headers: { 'content-type': 'application/json', 'content-length': '10' } });
  expect(result.statusCode).toBe(400);
  check(result.statusCode, result.body, 'malformed_request');
});

it.each([0, -1, 1.5, Infinity, 1_048_577])('rejects invalid constructor body limit %s', bodyLimit => {
  expect(() => createApiServer({ bodyLimit })).toThrow('Invalid API body limit');
});

it('emits only fixed field paths with a matching classified error and contains diagnostic failures', async () => {
  const app = server({ fieldIssue: () => 'folder_name_conflict' });
  app.get('/name', async () => { throw new ApiFault('conflict'); });
  app.get('/scope', async () => { throw new ApiFault('not_found'); });
  expect((await app.inject('/name')).json().fields).toEqual([{ path: '/name', code: 'conflict' }]);
  expect((await app.inject('/scope')).json().fields).toEqual([]);
  const broken = server({ fieldIssue: () => { throw new Error(canary); } });
  broken.get('/broken', async () => { throw new ApiFault('invalid_value'); });
  const response = await broken.inject('/broken');
  expect(check(response.statusCode, response.body, 'invalid_value').fields).toEqual([]);
});
