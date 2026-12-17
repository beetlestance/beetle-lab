import { describe, expect, it } from 'vitest';
import { HOST, LAB, OIDC, oidcInstallation, ownerStore, reason } from './fixture.js';
import { ISSUER, OWNER } from './provider.js';
import type { Approval } from './provider.js';

const now = () => Math.floor(Date.now() / 1000);

describe('OIDC callback refusals (decision 058)', () => {
  it('refuses a replayed callback, a wrong or doubled state, and a missing or doubled login cookie', async () => {
    const lab = await oidcInstallation();
    const parts = await lab.begin();
    const good = `code=${parts.code}&state=${parts.state}`;
    const cases: [string, Record<string, string>][] = [
      [`code=${parts.code}&state=${'x'.repeat(43)}`, { cookie: parts.loginCookie }],
      [`${good}&state=${parts.state}`, { cookie: parts.loginCookie }],
      [good, {}],
      [good, { cookie: `${parts.loginCookie}; ${parts.loginCookie}` }],
    ];
    for (const [query, headers] of cases) {
      const refused = await lab.callback(query, headers);
      expect(refused.statusCode).toBe(303);
      expect(reason(refused.headers.location)).toEqual({ reason: 'expired', returnTo: null });
    }
    const signedIn = await lab.callback(good, { cookie: parts.loginCookie });
    expect(signedIn.headers.location).toBe(`${LAB}/`);
    const replay = await lab.callback(good, { cookie: parts.loginCookie });
    expect(reason(replay.headers.location).reason).toBe('expired');
    expect(lab.sessions.value().version).toBe(1);
    // The refused attempts never reached the provider's token endpoint.
    expect(lab.provider.tokenRequests).toHaveLength(1);
  });

  it('expires a login after 5 minutes', async () => {
    const lab = await oidcInstallation();
    const parts = await lab.begin();
    lab.time.monotonic += 300_000;
    const late = await lab.callback(`code=${parts.code}&state=${parts.state}`, { cookie: parts.loginCookie });
    expect(reason(late.headers.location).reason).toBe('expired');
    expect(lab.provider.tokenRequests).toHaveLength(0);
  });

  const tokenCases: [string, Approval][] = [
    ['a nonce mismatch', { claims: { nonce: 'another-nonce' } }],
    ['a wrong issuer', { claims: { iss: 'https://elsewhere.example.test/realms/lab' } }],
    ['a wrong audience', { claims: { aud: 'another-client' } }],
    ['an expired ID token', { claims: { iat: now() - 3600, exp: now() - 120 } }],
    ['a signature by an unpublished key', { foreignKey: true }],
  ];
  it.each(tokenCases)('fails %s without a session or an owner', async (_name, approval) => {
    const lab = await oidcInstallation();
    const flow = await lab.signIn(approval, '?return_to=%2Fruns');
    expect(reason(flow.response.headers.location)).toEqual({ reason: 'failed', returnTo: '/runs' });
    expect(flow.cookie).toBeUndefined();
    expect(lab.owners.value().version).toBe(0);
  });

  it('fails a code whose PKCE challenge does not match the verifier', async () => {
    const lab = await oidcInstallation();
    const started = await lab.start();
    const location = new URL(String(started.headers.location));
    location.searchParams.set('code_challenge', 'A'.repeat(43));
    const { code, state } = lab.provider.approve(location.href);
    const loginCookie = String(started.headers['set-cookie']).split(';')[0]!;
    const refused = await lab.callback(`code=${code}&state=${state}`, { cookie: loginCookie });
    expect(reason(refused.headers.location).reason).toBe('failed');
  });

  it('refuses an unverified first email and any account but the owner, storing nothing', async () => {
    const lab = await oidcInstallation();
    const unverified = await lab.signIn({ email_verified: false }, '?return_to=%2Fruns');
    expect(reason(unverified.response.headers.location)).toEqual({ reason: 'email_unverified', returnTo: '/runs' });
    const missing = await lab.signIn({ claims: { email_verified: undefined } });
    expect(reason(missing.response.headers.location).reason).toBe('email_unverified');
    const stranger = await lab.signIn({ email: 'other@example.test' });
    expect(reason(stranger.response.headers.location).reason).toBe('not_owner');
    expect(lab.owners.value()).toEqual({ version: 0, owner: null });
    expect(lab.sessions.value().version).toBe(0);
    await lab.signIn({ email: OWNER.toUpperCase() });
    expect(lab.owners.value().owner).toMatchObject({ subject: 'owner-subject', ownerEmail: OWNER });
    // Once claimed, the owner is the issuer and subject: the same verified email elsewhere is refused.
    const impostor = await lab.signIn({ sub: 'impostor' });
    expect(reason(impostor.response.headers.location).reason).toBe('not_owner');
  });

  it('answers unavailable when the owner store fails', async () => {
    const owners = ownerStore();
    const lab = await oidcInstallation({ owners });
    owners.fail(true);
    const flow = await lab.signIn();
    expect(reason(flow.response.headers.location).reason).toBe('unavailable');
    expect(flow.cookie).toBeUndefined();
  });
});

describe('OIDC start refusals (decision 058)', () => {
  it('refuses a backchannel redirect and reports the provider as unavailable', async () => {
    const lab = await oidcInstallation({ mode: 'redirect' });
    const started = await lab.start('?return_to=%2Fruns');
    expect(reason(started.headers.location)).toEqual({ reason: 'unavailable', returnTo: '/runs' });
    expect(started.headers['set-cookie']).toBeUndefined();
    expect(lab.provider.paths).toEqual(['/realms/lab/.well-known/openid-configuration']);
  });

  it.each([
    ['https://evil.example.test/x', `${LAB}/`],
    ['//evil.example.test/x', `${LAB}/`],
    ['/\\evil.example.test', `${LAB}/`],
    ['/api/v2/organizations', `${LAB}/`],
    ['runs', `${LAB}/`],
    ['/runs#latest', `${LAB}/runs#latest`],
  ])('keeps return_to %s on the site', async (target, expected) => {
    const lab = await oidcInstallation();
    const flow = await lab.signIn({}, `?return_to=${encodeURIComponent(target)}`);
    expect(flow.response.headers.location).toBe(expected);
  });

  it('answers only at the configured Host, with a JSON refusal', async () => {
    const lab = await oidcInstallation();
    for (const host of ['evil.example.test', `${HOST}:444`]) {
      const start = await lab.start('', { host });
      expect(start.statusCode).toBe(403);
      expect(start.json()).toMatchObject({ code: 'forbidden' });
      const callback = await lab.callback('code=x&state=y', { host });
      expect(callback.statusCode).toBe(403);
    }
    const facts = await lab.server.inject({ url: OIDC, headers: { host: HOST, origin: 'https://evil.example.test' } });
    expect(facts.statusCode).toBe(403);
  });

  it('admits 10 starts a minute, then answers busy until the window passes', async () => {
    const lab = await oidcInstallation();
    for (let index = 0; index < 10; index++) expect(new URL(String((await lab.start()).headers.location)).origin).toBe(new URL(ISSUER).origin);
    expect(reason((await lab.start()).headers.location).reason).toBe('busy');
    lab.time.monotonic += 60_000;
    expect(new URL(String((await lab.start()).headers.location)).origin).toBe(new URL(ISSUER).origin);
  });

  it('replaces the earlier login of the same browser', async () => {
    const lab = await oidcInstallation();
    const first = await lab.begin();
    const second = await lab.start('', { cookie: first.loginCookie });
    expect(second.statusCode).toBe(303);
    const stale = await lab.callback(`code=${first.code}&state=${first.state}`, { cookie: first.loginCookie });
    expect(reason(stale.headers.location).reason).toBe('expired');
  });
});
