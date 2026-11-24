import { afterEach, expect, it } from 'vitest';
import type { InputRecord } from '../../../src/ports/inputs.js';
import { storageFixture } from '../../storage/fixture.js';
import { setup, create, publish, base, host, origin, scope, requestId, uuid } from './fixture.js';
import type { App } from './fixture.js';
const fixture = storageFixture();
const apps: App[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.close(); });

it('renames a published input once per request ID with its expected version', async () => {
  const app = await setup(fixture); apps.push(app);
  const record = await publish(app);
  expect(record.state).toBe('published');
  const payload = { scope, requestId: requestId(), expectedVersion: record.version, name: '  users.csv ' };
  const url = `${base}/${record.id}`;
  const renamed = await app.server.inject({ method: 'PATCH', url, headers: app.headers, payload });
  expect(renamed.statusCode).toBe(200);
  expect(renamed.headers['cache-control']).toBe('no-store');
  const body = renamed.json<InputRecord>();
  expect(body).toMatchObject({ id: record.id, name: 'users.csv', version: record.version + 1, state: 'published',
    sha256: record.sha256, bytes: record.bytes, folderId: record.folderId });
  const replay = await app.server.inject({ method: 'PATCH', url, headers: app.headers, payload });
  expect(replay.statusCode).toBe(200); expect(replay.json()).toEqual(body);
  const reuse = await app.server.inject({ method: 'PATCH', url, headers: app.headers, payload: { ...payload, name: 'other.csv' } });
  expect(reuse.statusCode).toBe(409);
  const stale = await app.server.inject({ method: 'PATCH', url, headers: app.headers, payload: { ...payload, requestId: requestId() } });
  expect(stale.statusCode).toBe(409); expect(stale.json()).toMatchObject({ code: 'conflict', fields: [] });
  expect(stale.json()).not.toHaveProperty('reason');
  expect((await app.service.get({ scope, id: record.id })).name).toBe('users.csv');
});

it('needs a session, CSRF, a valid name and the route scope; refuses unpublished and missing inputs', async () => {
  const app = await setup(fixture); apps.push(app);
  const { record } = await create(app, 'abc');
  const url = `${base}/${record.id}`;
  const payload = { scope, requestId: requestId(), expectedVersion: record.version, name: 'renamed.csv' };
  expect((await app.server.inject({ method: 'PATCH', url, headers: { host, origin }, payload })).statusCode).toBe(401);
  expect((await app.server.inject({ method: 'PATCH', url, headers: { ...app.headers, 'x-beetle-csrf': 'wrong' }, payload })).statusCode).toBe(403);
  for (const name of ['', 'x'.repeat(129), 'tab\there']) {
    expect((await app.server.inject({ method: 'PATCH', url, headers: app.headers, payload: { ...payload, name } })).statusCode).toBe(400);
  }
  expect((await app.server.inject({ method: 'PATCH', url, headers: app.headers, payload: { ...payload, extra: 1 } })).statusCode).toBe(400);
  const foreign = { ...scope, workspaceId: uuid(77) };
  expect((await app.server.inject({ method: 'PATCH', url, headers: app.headers, payload: { ...payload, scope: foreign } })).statusCode).toBe(404);
  const staging = await app.server.inject({ method: 'PATCH', url, headers: app.headers, payload });
  expect(staging.statusCode).toBe(409);
  const missing = await app.server.inject({ method: 'PATCH', url: `${base}/${uuid(78)}`, headers: app.headers, payload: { ...payload, requestId: requestId() } });
  expect(missing.statusCode).toBe(404);
  expect((await app.service.get({ scope, id: record.id })).name).toBe('Synthetic input');
});
