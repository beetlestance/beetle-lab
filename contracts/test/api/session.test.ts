import { expect, it } from 'vitest';
import { apiOperations, validateApi } from '../../src/api/index.js';

it('accepts bounded bootstrap credentials and never an ambient session identifier', () => {
  expect(validateApi('PairBrowserRequest', { bootstrapToken: 'a'.repeat(43) }).ok).toBe(true);
  for (const token of ['', 'a'.repeat(42), 'a'.repeat(44), 'a'.repeat(42) + '=', 'a'.repeat(42) + '\n']) {
    expect(validateApi('PairBrowserRequest', { bootstrapToken: token }).ok).toBe(false);
  }
  expect(validateApi('PairBrowserRequest', { bootstrapToken: 'a'.repeat(43), sessionId: 'private' }).ok).toBe(false);
});

it('exposes only installation-wide local authority, fixed expiry and CSRF on session replies', () => {
  const session = { scope: 'local-admin', csrfToken: 'a'.repeat(43), expiresAt: '2026-11-07T12:00:00.000Z' };
  expect(validateApi('BrowserSession', session).ok).toBe(true);
  for (const extra of [{ sessionId: 'private' }, { bootstrapToken: 'private' }, { role: 'owner' }]) {
    expect(validateApi('BrowserSession', { ...session, ...extra }).ok).toBe(false);
  }
  for (const expiry of ['2026-11-07', '2026-11-07T12:00:00+00:00', '2026-02-30T12:00:00.000Z']) {
    expect(validateApi('BrowserSession', { ...session, expiresAt: expiry }).ok).toBe(false);
  }
  expect(validateApi('BrowserSession', { ...session, scope: 'organization' }).ok).toBe(false);
});

it('requires explicit logout and describes auth operations without creating routes', () => {
  expect(validateApi('LogoutBrowserRequest', {}).ok).toBe(true);
  expect(validateApi('LogoutBrowserRequest', { csrfToken: 'a'.repeat(43) }).ok).toBe(false);
  expect(validateApi('LogoutBrowserReceipt', { loggedOut: true }).ok).toBe(true);
  expect(validateApi('LogoutBrowserReceipt', { loggedOut: false }).ok).toBe(false);
  expect(apiOperations.filter(operation => operation.path.startsWith('/api/v2/auth/'))
    .map(operation => [operation.name, operation.method, operation.successStatus])).toEqual([
      ['openLocalBrowserSession', 'POST', 200], ['pairBrowserSession', 'POST', 200], ['getBrowserSession', 'GET', 200], ['logoutBrowserSession', 'POST', 200],
      ['getOidcSignIn', 'GET', 200],
    ]);
});

it('keeps automatic grants empty and exposes only the optional local access mode', () => {
  expect(validateApi('OpenLocalBrowserRequest', {}).ok).toBe(true);
  expect(validateApi('OpenLocalBrowserRequest', {bootstrapToken: 'a'.repeat(43)}).ok).toBe(false);
  const view = {scope: 'local-admin', csrfToken: 'a'.repeat(43), expiresAt: '2026-11-12T08:00:00.000Z'};
  expect(validateApi('BrowserSession', {...view, accessMode: 'automatic'}).ok).toBe(true);
  expect(validateApi('BrowserSession', {...view, accessMode: 'hosted'}).ok).toBe(false);
});

it('describes OIDC sign-in with fixed session hours and an account only beside an access mode', () => {
  const signIn = {provider: 'idp.example.test', sessionHours: 8, owned: true};
  expect(validateApi('OidcSignIn', signIn).ok).toBe(true);
  for (const wrong of [{sessionHours: 24}, {provider: ''}, {issuer: 'https://idp.example.test'}]) {
    expect(validateApi('OidcSignIn', {...signIn, ...wrong}).ok).toBe(false);
  }
  const view = {scope: 'local-admin', csrfToken: 'a'.repeat(43), expiresAt: '2026-12-17T08:00:00.000Z'};
  const account = {name: null, email: 'owner@example.test'};
  expect(validateApi('BrowserSession', {...view, accessMode: 'oidc', account}).ok).toBe(true);
  expect(validateApi('BrowserSession', {...view, account}).ok).toBe(false);
});

it('describes the automation token without ever returning it after creation (decision 059)', () => {
  const createdAt = '2026-12-17T08:00:00.000Z';
  expect(validateApi('AutomationTokenStatus', {configured: false, createdAt: null}).ok).toBe(true);
  expect(validateApi('AutomationTokenStatus', {configured: true, createdAt}).ok).toBe(true);
  expect(validateApi('AutomationTokenStatus', {configured: true, createdAt, token: 'a'.repeat(43)}).ok).toBe(false);
  expect(validateApi('AutomationTokenGrant', {token: 'a'.repeat(43), createdAt}).ok).toBe(true);
  expect(validateApi('AutomationTokenGrant', {token: 'a'.repeat(42), createdAt}).ok).toBe(false);
  const routes = apiOperations.filter(operation => operation.path === '/api/v2/installation/automation-token')
    .map(operation => [operation.name, operation.method]);
  expect(routes).toEqual([['getAutomationToken', 'GET'], ['createAutomationToken', 'PUT'], ['deleteAutomationToken', 'DELETE']]);
});
