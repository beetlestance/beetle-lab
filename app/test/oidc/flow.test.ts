import { describe, expect, it } from 'vitest';
import { validateApi } from '@beetle/contracts/api';
import { fixture } from '../../src/adapters/inbound/http/session/test-fixture.js';
import { HOST, LAB, OIDC, oidcInstallation, ownerStore, reason, sessionStore } from './fixture.js';
import { CLIENT_ID, ISSUER, OWNER } from './provider.js';

const json = { host: HOST, origin: LAB, 'content-type': 'application/json' };

describe('OIDC sign-in (decision 058)', () => {
  it('signs the owner in with state, nonce and PKCE, and claims the installation once', async () => {
    const lab = await oidcInstallation();
    const facts = await lab.server.inject({ url: OIDC, headers: { host: HOST } });
    expect(facts.statusCode).toBe(200);
    expect(facts.headers['cache-control']).toBe('no-store');
    expect(facts.json()).toEqual({ provider: 'identity.example.test', sessionHours: 8, owned: false });
    expect(validateApi('OidcSignIn', facts.json()).ok).toBe(true);

    const flow = await lab.signIn({}, '?return_to=%2Fruns%3Fpage%3D2');
    expect(flow.started.statusCode).toBe(303);
    expect(String(flow.started.headers['set-cookie'])).toMatch(
      /^__Host-beetle_oidc=[A-Za-z0-9_-]{43}; Max-Age=300; Path=\/; Secure; HttpOnly; SameSite=Lax$/,
    );
    const authorize = new URL(flow.location);
    expect(authorize.origin + authorize.pathname).toBe(`${ISSUER}/protocol/openid-connect/auth`);
    expect(Object.fromEntries(authorize.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: `${LAB}${OIDC}/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      code_challenge_method: 'S256',
    });
    expect(authorize.searchParams.get('prompt')).toBeNull();
    expect(flow.response.statusCode).toBe(303);
    expect(flow.response.headers.location).toBe(`${LAB}/runs?page=2`);
    expect(flow.response.headers['referrer-policy']).toBe('no-referrer');
    expect(flow.cookies).toContain('__Host-beetle_oidc=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax');
    expect(flow.cookies.find((value) => value.startsWith('beetle_session='))).toMatch(
      /Path=\/api\/v2\/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure$/,
    );
    // The token request carried the PKCE verifier and the client's credentials, server to server.
    expect(lab.provider.tokenRequests[0]!.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const view = await lab.readSession(flow.cookie);
    expect(view.statusCode).toBe(200);
    expect(view.json()).toMatchObject({ accessMode: 'oidc', account: { name: 'Synthetic Owner', email: OWNER } });
    expect(validateApi('BrowserSession', view.json()).ok).toBe(true);
    expect(lab.owners.value()).toMatchObject({
      version: 1,
      owner: { issuer: ISSUER, subject: 'owner-subject', ownerEmail: OWNER, email: OWNER },
    });
    expect(JSON.stringify(lab.sessions.value())).not.toContain(flow.cookie!.split('=')[1]);
    expect((await lab.server.inject({ url: OIDC, headers: { host: HOST } })).json()).toMatchObject({ owned: true });
  });

  it('asks for a session through sign-in only: no local exchange, no pairing, sign_in_required', async () => {
    const lab = await oidcInstallation();
    const missing = await lab.readSession();
    expect(missing.statusCode).toBe(401);
    expect(missing.json()).toMatchObject({ code: 'sign_in_required', message: 'Sign-in required' });
    const local = await lab.server.inject({
      method: 'POST',
      url: '/api/v2/auth/local',
      headers: { ...json, 'x-beetle-local': '1' },
      payload: {},
    });
    expect(local.json()).toMatchObject({ code: 'sign_in_required' });
    const pair = await lab.server.inject({
      method: 'POST',
      url: '/api/v2/auth/pair',
      headers: { ...json, 'x-beetle-pair': '1' },
      payload: { bootstrapToken: lab.session.bootstrapToken },
    });
    expect(pair.statusCode).toBe(403);
    expect(lab.sessions.value()).toEqual({ version: 0, session: null });
  });

  it('keeps one live session: a new sign-in replaces it, and sign-out ends it', async () => {
    const lab = await oidcInstallation();
    const first = await lab.signIn();
    const second = await lab.signIn();
    expect(second.cookie).not.toBe(first.cookie);
    expect((await lab.readSession(first.cookie)).statusCode).toBe(401);
    const view = (await lab.readSession(second.cookie)).json<{ csrfToken: string }>();
    expect(lab.owners.value().version).toBe(1);
    const out = await lab.server.inject({
      method: 'POST',
      url: '/api/v2/auth/logout',
      headers: { ...json, cookie: second.cookie!, 'x-beetle-csrf': view.csrfToken },
      payload: {},
    });
    expect(out.statusCode).toBe(200);
    expect(lab.sessions.value().session).toBeNull();
    expect((await lab.readSession(second.cookie)).json()).toMatchObject({ code: 'sign_in_required' });
  });

  it('restores the session after a restart and refuses a cookie issued in automatic mode', async () => {
    const sessions = sessionStore();
    const owners = ownerStore();
    const lab = await oidcInstallation({ sessions, owners });
    const flow = await lab.signIn();
    const restarted = await oidcInstallation({ sessions, owners });
    expect((await restarted.readSession(flow.cookie)).json()).toMatchObject({ accessMode: 'oidc' });

    const loopback = sessionStore();
    const automatic = fixture({ automatic: { initial: loopback.value(), store: loopback.store } });
    const granted = await automatic.server.inject({
      method: 'POST',
      url: '/api/v2/auth/local',
      headers: { host: '127.0.0.1:43127', origin: 'http://127.0.0.1:43127', 'content-type': 'application/json', 'x-beetle-local': '1' },
      payload: {},
    });
    const cookie = String(granted.headers['set-cookie']).split(';')[0]!;
    await automatic.server.close();
    const network = await oidcInstallation({ sessions: loopback });
    expect((await network.readSession(cookie)).json()).toMatchObject({ code: 'sign_in_required' });
  });

  it('sends prompt=login for "use another account" and refreshes the owner name only for the owner', async () => {
    const lab = await oidcInstallation();
    await lab.signIn();
    const again = await lab.begin({}, '?prompt=login');
    expect(new URL(again.location).searchParams.get('prompt')).toBe('login');
    await lab.callback(`code=${again.code}&state=${again.state}`, { cookie: again.loginCookie });
    const renamed = await lab.signIn({ name: 'Renamed Owner' });
    expect(renamed.response.statusCode).toBe(303);
    expect(lab.owners.value()).toMatchObject({ version: 2, owner: { name: 'Renamed Owner' } });
    const stranger = await lab.signIn({ sub: 'someone-else', email: 'other@example.test', name: 'X' });
    expect(reason(stranger.response.headers.location).reason).toBe('not_owner');
    expect(lab.owners.value().version).toBe(2);
  });

  it('lets a verified sign-in claim again once the configured owner email changes', async () => {
    const owners = ownerStore({
      version: 3,
      owner: {
        issuer: ISSUER,
        subject: 'old-subject',
        ownerEmail: 'former@example.test',
        email: 'former@example.test',
        name: null,
        claimedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    const lab = await oidcInstallation({ owners });
    expect((await lab.server.inject({ url: OIDC, headers: { host: HOST } })).json()).toMatchObject({ owned: false });
    const flow = await lab.signIn();
    expect(flow.response.headers.location).toBe(`${LAB}/`);
    expect(owners.value()).toMatchObject({ version: 4, owner: { subject: 'owner-subject', ownerEmail: OWNER } });
  });
});
