import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { OidcSettings } from '../../src/adapters/inbound/http/session/oidc-client.js';

/**
 * A synthetic OpenID provider on 127.0.0.1 for tests: discovery, token, key set and userinfo, with
 * RS256 ID tokens signed by a key made per run. The issuer is a fixed HTTPS name; the backend reaches
 * the server through `BEETLE_OIDC_BACKCHANNEL_ORIGIN`. The browser's visit to the provider is
 * simulated by `approve`, which reads the authorization request and returns a single-use code.
 */
export const ISSUER = 'https://identity.example.test/realms/lab';
export const CLIENT_ID = 'beetle-lab';
const SECRET = 'synthetic-client-secret';
export const OWNER = 'owner@example.test';
const KID = 'synthetic-key';

export interface Approval {
  readonly sub?: string;
  readonly email?: string;
  readonly email_verified?: boolean;
  readonly name?: string;
  /** Overrides of the signed claims: a wrong iss, aud or nonce, or an expired token. */
  readonly claims?: Record<string, unknown>;
  /** Sign with another key than the published one. */
  readonly foreignKey?: boolean;
}
interface Grant {
  readonly redirect: string;
  readonly challenge: string;
  readonly nonce: string;
  readonly approval: Approval;
}
export type ProviderMode = 'normal' | 'redirect';

function body(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}
function jwt(claims: object, key: KeyObject): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const payload = `${encode({ alg: 'RS256', kid: KID, typ: 'JWT' })}.${encode(claims)}`;
  return `${payload}.${sign('RSA-SHA256', Buffer.from(payload), key).toString('base64url')}`;
}

const discoveryDocument = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
  token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
  jwks_uri: `${ISSUER}/protocol/openid-connect/certs`,
  userinfo_endpoint: `${ISSUER}/protocol/openid-connect/userinfo`,
  response_types_supported: ['code'],
  id_token_signing_alg_values_supported: ['RS256'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
};
function send(response: ServerResponse, status: number, value: object) {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
}
function clientAuthenticated(request: IncomingMessage, form: URLSearchParams): boolean {
  const basic = Buffer.from(`${CLIENT_ID}:${SECRET}`).toString('base64');
  if (request.headers.authorization === `Basic ${basic}`) return true;
  return form.get('client_id') === CLIENT_ID && form.get('client_secret') === SECRET;
}
/** The code's grant, taken once, if the PKCE verifier and redirect URI match it. */
function takeGrant(grants: Map<string, Grant>, form: URLSearchParams): Grant | undefined {
  const code = form.get('code') ?? '';
  const grant = grants.get(code);
  grants.delete(code);
  const challenge = createHash('sha256')
    .update(form.get('code_verifier') ?? '')
    .digest('base64url');
  return grant && grant.challenge === challenge && grant.redirect === form.get('redirect_uri') ? grant : undefined;
}
function idToken(grant: Grant, key: KeyObject): string {
  const now = Math.floor(Date.now() / 1000);
  const { sub = 'owner-subject', email = OWNER, email_verified = true, name = 'Synthetic Owner' } = grant.approval;
  const claims = { iss: ISSUER, aud: CLIENT_ID, sub, nonce: grant.nonce, iat: now, exp: now + 300, email, email_verified, name };
  return jwt({ ...claims, ...grant.approval.claims }, key);
}

export async function startProvider(mode: ProviderMode = 'normal') {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const foreign = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const grants = new Map<string, Grant>();
  const paths: string[] = [];
  const tokenRequests: URLSearchParams[] = [];
  const issuer = new URL(ISSUER);
  async function token(request: IncomingMessage, response: ServerResponse) {
    const form = new URLSearchParams(await body(request));
    tokenRequests.push(form);
    const authenticated = clientAuthenticated(request, form);
    const grant = takeGrant(grants, form);
    if (!authenticated) return send(response, 401, { error: 'invalid_client' });
    if (!grant) return send(response, 400, { error: 'invalid_grant' });
    const key = grant.approval.foreignKey ? foreign.privateKey : keys.privateKey;
    send(response, 200, {
      access_token: randomBytes(16).toString('hex'),
      token_type: 'Bearer',
      expires_in: 300,
      id_token: idToken(grant, key),
    });
  }
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    paths.push(path);
    if (path === `${issuer.pathname}/.well-known/openid-configuration`)
      return mode === 'redirect'
        ? void response.writeHead(302, { Location: '/elsewhere' }).end()
        : send(response, 200, discoveryDocument);
    if (path === `${issuer.pathname}/protocol/openid-connect/token` && request.method === 'POST')
      return void token(request, response);
    if (path === `${issuer.pathname}/protocol/openid-connect/certs`)
      return send(response, 200, { keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' }] });
    if (path === `${issuer.pathname}/protocol/openid-connect/userinfo`) return send(response, 200, { sub: 'owner-subject' });
    send(response, 404, {});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('expected a TCP provider');
  const backchannelOrigin = new URL(`http://127.0.0.1:${address.port}`);
  const settings: OidcSettings = {
    issuer,
    backchannelOrigin,
    clientId: CLIENT_ID,
    clientSecret: SECRET,
    ownerEmail: OWNER,
  };
  /** The provider's answer to an authorization request URL: a code, sent back with the request's state. */
  function approve(location: string, approval: Approval = {}): { code: string; state: string } {
    const request = new URL(location);
    if (request.origin !== issuer.origin) throw new Error(`not the issuer: ${request.origin}`);
    const query = request.searchParams;
    if (query.get('client_id') !== CLIENT_ID || query.get('code_challenge_method') !== 'S256')
      throw new Error('unexpected authorization request');
    const code = randomBytes(16).toString('base64url');
    grants.set(code, {
      redirect: query.get('redirect_uri')!,
      challenge: query.get('code_challenge')!,
      nonce: query.get('nonce')!,
      approval,
    });
    return { code, state: query.get('state')! };
  }
  return {
    settings,
    paths,
    tokenRequests,
    approve,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
export type SyntheticProvider = Awaited<ReturnType<typeof startProvider>>;
