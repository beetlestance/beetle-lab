import { expect, it } from 'vitest';
import type { AutomationTokenGrant, BrowserSession } from '@beetle/contracts/api';
import type { AutomationTokenRecord, AutomationTokenStore } from '../../src/ports/automation-token.js';
import { HOST, LAB, oidcInstallation } from './fixture.js';

function tokenStore(): AutomationTokenStore {
  let record: AutomationTokenRecord = { version: 0, token: null };
  return {
    load: async () => record,
    save: async (expectedVersion, token) => {
      if (record.version !== expectedVersion) throw new Error('conflict');
      return (record = { version: expectedVersion + 1, token });
    },
  };
}

it('lets the signed-in OIDC owner create a token that automation uses without a browser session (decision 059)', async () => {
  const lab = await oidcInstallation({ tokens: tokenStore() });
  const list = '/api/v2/organizations?limit=100';
  expect((await lab.server.inject({ url: list, headers: { host: HOST } })).json()).toMatchObject({ code: 'sign_in_required' });
  const { cookie } = await lab.signIn();
  const view = (await lab.readSession(cookie)).json<BrowserSession>();
  const headers = { host: HOST, origin: LAB, cookie: cookie!, 'x-beetle-csrf': view.csrfToken };
  const created = await lab.server.inject({ method: 'PUT', url: '/api/v2/installation/automation-token', headers, payload: {} });
  expect(created.statusCode).toBe(200);
  const { token } = created.json<AutomationTokenGrant>();
  const read = await lab.server.inject({ url: list, headers: { host: HOST, authorization: `Bearer ${token}` } });
  expect(read.statusCode).toBe(200);
  const session = await lab.server.inject({ url: '/api/v2/auth/session', headers: { host: HOST, authorization: `Bearer ${token}` } });
  expect(session.statusCode).toBe(403);
});
