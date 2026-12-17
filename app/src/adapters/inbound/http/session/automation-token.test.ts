import { afterEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { apiOperations, validateApi } from '@beetle/contracts/api';
import type { AutomationTokenGrant } from '@beetle/contracts/api';
import type { AutomationTokenRecord, AutomationTokenStore } from '../../../../ports/automation-token.js';
import { apiRoutePath } from '../api-route.js';
import { authPath, fixture, host, origin, organizationsPath, pairHeaders } from './test-fixture.js';

const tokenPath = '/api/v2/installation/automation-token';
const runsPath = (name: string) => apiRoutePath(apiOperations.find((operation) => operation.name === name)!.path);
const servers: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
function memoryStore(fail?: () => boolean) {
  let record: AutomationTokenRecord = { version: 0, token: null };
  const store: AutomationTokenStore = {
    load: async () => record,
    save: async (expectedVersion, token) => {
      if (fail?.()) throw new Error('synthetic storage failure');
      if (expectedVersion !== record.version) throw Object.assign(new Error('conflict'), { code: 'conflict' });
      record = { version: record.version + 1, token };
      return record;
    },
  };
  return { store, record: () => record };
}
async function setup(fail?: () => boolean) {
  const memory = memoryStore(fail);
  // No initial record: the token row is read on first use.
  const value = fixture({ automationToken: { store: memory.store } });
  servers.push(value.server);
  // A stand-in for the run route: in the token's allow-list, guarded by the same authorize hook.
  value.server.post(runsPath('createRun'), { onRequest: value.session.authorize }, async () => ({ ok: true }));
  value.server.post(runsPath('retryRun'), { onRequest: value.session.authorize }, async () => ({ ok: true }));
  const { headers } = await value.paired();
  const create = async () => {
    const reply = await value.server.inject({ method: 'PUT', url: tokenPath, headers, payload: {} });
    expect(reply.statusCode).toBe(200);
    return reply.json<AutomationTokenGrant>();
  };
  return { ...value, memory, headers, create };
}
const bearer = (token: string) => ({ host, authorization: `Bearer ${token}` });

it('lets the owner create, read and delete the token with a session and CSRF; the plaintext is returned once', async () => {
  const { server, headers, create, memory } = await setup();
  const status = () => server.inject({ url: tokenPath, headers: { host, cookie: headers.cookie } });
  expect((await status()).json()).toEqual({ configured: false, createdAt: null });
  const csrfMissing = { host, origin, cookie: headers.cookie };
  expect((await server.inject({ method: 'PUT', url: tokenPath, headers: csrfMissing, payload: {} })).statusCode).toBe(
    403,
  );
  const grant = await create();
  expect(validateApi('AutomationTokenGrant', grant).ok).toBe(true);
  expect((await status()).json()).toEqual({ configured: true, createdAt: grant.createdAt });
  expect((await status()).body).not.toContain(grant.token);
  // Only the SHA-256 digest is stored.
  const digest = createHash('sha256').update(grant.token).digest('base64url');
  expect(memory.record().token).toEqual({ tokenSha256: digest, createdAt: grant.createdAt });
  const removed = await server.inject({ method: 'DELETE', url: tokenPath, headers, payload: {} });
  expect(removed.json()).toEqual({ configured: false, createdAt: null });
  expect(
    (await server.inject({ url: `${organizationsPath}?limit=100`, headers: bearer(grant.token) })).statusCode,
  ).toBe(401);
});

it('admits a token on allow-listed reads and writes without Origin or CSRF, and never reads the cookie', async () => {
  const { server, headers, create, list } = await setup();
  const { token } = await create();
  const read = await server.inject({ url: `${organizationsPath}?limit=100`, headers: bearer(token) });
  expect(read.statusCode).toBe(200);
  expect(list).toHaveBeenCalledTimes(1);
  const ids = {
    organizationId: '10000000-0000-4000-8000-000000000001',
    workspaceId: '10000000-0000-4000-8000-000000000002',
  };
  const run = runsPath('createRun')
    .replace(':organizationId', ids.organizationId)
    .replace(':workspaceId', ids.workspaceId);
  expect((await server.inject({ method: 'POST', url: run, headers: bearer(token), payload: {} })).statusCode).toBe(200);
  // A wrong token with a valid session cookie is still refused: no fallback to the cookie.
  const wrong = await server.inject({
    url: `${organizationsPath}?limit=100`,
    headers: { ...bearer('A'.repeat(43)), cookie: headers.cookie },
  });
  expect(wrong.statusCode).toBe(401);
  expect(wrong.json()).toMatchObject({ code: 'token_invalid' });
  for (const authorization of ['', `Basic ${token}`, `Bearer ${token} `, `Bearer ${token.slice(1)}`, token])
    expect(
      (await server.inject({ url: `${organizationsPath}?limit=100`, headers: { host, authorization } })).statusCode,
    ).toBe(401);
});

it('refuses the token outside its allow-list, including token management and session routes', async () => {
  const { server, create, execute, session } = await setup();
  const { token } = await create();
  const ids = {
    organizationId: '10000000-0000-4000-8000-000000000001',
    workspaceId: '10000000-0000-4000-8000-000000000002',
    runId: '10000000-0000-4000-8000-000000000003',
  };
  let retry = runsPath('retryRun');
  for (const [key, value] of Object.entries(ids)) retry = retry.replace(`:${key}`, value);
  const refused = [
    { method: 'POST' as const, url: organizationsPath, payload: { name: 'x' } },
    { method: 'POST' as const, url: retry, payload: {} },
    { method: 'GET' as const, url: tokenPath },
    { method: 'PUT' as const, url: tokenPath, payload: {} },
    { method: 'DELETE' as const, url: tokenPath, payload: {} },
    { method: 'GET' as const, url: `${authPath}session` },
    { method: 'POST' as const, url: `${authPath}logout`, payload: {} },
  ];
  for (const request of refused) {
    const reply = await server.inject({ ...request, headers: bearer(token) });
    expect(reply.statusCode, `${request.method} ${request.url}`).toBe(403);
  }
  const exchange = await server.inject({
    method: 'POST',
    url: `${authPath}pair`,
    headers: { ...pairHeaders, authorization: `Bearer ${token}` },
    payload: { bootstrapToken: session.bootstrapToken },
  });
  expect(exchange.statusCode).toBe(403);
  expect(execute).not.toHaveBeenCalled();
  // The token keeps the exact Host, and a sent Origin must still match.
  expect(
    (
      await server.inject({
        url: `${organizationsPath}?limit=100`,
        headers: { ...bearer(token), host: 'foreign.invalid' },
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await server.inject({
        url: `${organizationsPath}?limit=100`,
        headers: { ...bearer(token), origin: 'http://foreign.invalid' },
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await server.inject({
        url: `${organizationsPath}?limit=100`,
        headers: { ...bearer(token), 'sec-fetch-site': 'cross-site' },
      })
    ).statusCode,
  ).toBe(403);
});

it('replaces the token on rotation and rereads the row after a failed write', async () => {
  let failing = false;
  const { server, headers, create } = await setup(() => failing);
  const first = await create();
  const second = await create();
  expect(
    (await server.inject({ url: `${organizationsPath}?limit=100`, headers: bearer(first.token) })).statusCode,
  ).toBe(401);
  expect(
    (await server.inject({ url: `${organizationsPath}?limit=100`, headers: bearer(second.token) })).statusCode,
  ).toBe(200);
  failing = true;
  expect((await server.inject({ method: 'DELETE', url: tokenPath, headers, payload: {} })).statusCode).toBe(500);
  failing = false;
  expect(
    (await server.inject({ url: `${organizationsPath}?limit=100`, headers: bearer(second.token) })).statusCode,
  ).toBe(200);
});

it('refuses every Authorization header without a token store, where nothing can be configured', async () => {
  const value = fixture();
  servers.push(value.server);
  const { headers } = await value.paired();
  expect((await value.server.inject({ url: tokenPath, headers: { host, cookie: headers.cookie } })).json()).toEqual({
    configured: false,
    createdAt: null,
  });
  expect((await value.server.inject({ method: 'PUT', url: tokenPath, headers, payload: {} })).statusCode).toBe(403);
  expect(
    (await value.server.inject({ url: `${organizationsPath}?limit=100`, headers: bearer('A'.repeat(43)) })).statusCode,
  ).toBe(401);
});
