import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { apiMessageSchemas, apiOperations } from '@beetle/contracts/api';
import { ApiFault } from '../api-errors.js';
import { checkOrigin, requestHeaders, singleHeader } from './headers.js';
import type { ExternalOrigin } from './headers.js';
import type { Grant } from './state.js';
import type { Identity, OidcClient } from './oidc-client.js';
import { loginCookie, OIDC_PATH, onSite, presentedLogin, reasonPage } from './oidc-login.js';
import type { PendingLogins } from './oidc-login.js';
import type { SignInReason } from './oidc-login.js';
import type { AccessStore, OwnerClaim } from '../../../../ports/access.js';
import { storedIdentity } from './identity.js';
import type { UserSessions } from './user-sessions.js';

/** How long a browser session lasts (state.ts SESSION_MS). */
const SESSION_HOURS = 8;
const MAX_URL = 8192;

export interface OidcRoutesOptions {
  readonly origin: ExternalOrigin;
  readonly client: OidcClient;
  /** The issuer's host, shown on the sign-in page; never the client id or secret. */
  readonly provider: string;
  readonly store: AccessStore;
  /** Decision 077: every verified sign-in opens its own session row for its user. */
  readonly sessions: UserSessions;
  readonly claim: OwnerClaim;
  readonly logins: PendingLogins;
  sessionCookie(value: string): string;
}

/** A browser navigates sign-in, so its failures are a redirect to the sign-in page, not JSON. */
function refuse(reply: FastifyReply, origin: URL, reason: SignInReason, returnTo?: string) {
  return reply
    .code(303)
    .header('Location', reasonPage(origin, reason, returnTo))
    .send();
}
/** Start and callback answer only at the configured address (exact Host); else JSON 403. */
function navigation(request: FastifyRequest, reply: FastifyReply, origin: ExternalOrigin, suffix: string): URL {
  reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
  const headers = requestHeaders(request);
  if (singleHeader(headers, 'host') !== origin.authority || request.url.length > MAX_URL)
    throw new ApiFault('forbidden');
  const url = new URL(`${OIDC_PATH}/${suffix}`, origin.origin);
  const query = request.url.indexOf('?');
  if (query >= 0) url.search = request.url.slice(query);
  return url;
}
function issueFailure(error: unknown): SignInReason {
  return error instanceof ApiFault && error.code === 'rate_limited' ? 'busy' : 'unavailable';
}

/**
 * `GET /api/v2/auth/oidc` (getOidcSignIn), public and registered in every mode: without OIDC it is
 * `not_found`, which tells the web app to use the local exchange or pairing instead.
 */
export function registerSignInFacts(
  server: FastifyInstance,
  origin: ExternalOrigin,
  facts: { readonly provider: string; owned(): Promise<boolean> } | undefined,
): void {
  const operation = apiOperations.find((candidate) => candidate.name === 'getOidcSignIn')!;
  server.route({
    method: operation.method,
    url: operation.path,
    schema: { response: { [operation.successStatus]: apiMessageSchemas[operation.response] } },
    handler: async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      checkOrigin(requestHeaders(request), origin, false);
      if (!facts) throw new ApiFault('not_found');
      return { provider: facts.provider, sessionHours: SESSION_HOURS, owned: await facts.owned() };
    },
  });
}

/** Decision 058: `GET /api/v2/auth/oidc/start` and `/callback`. */
export function registerOidcRoutes(server: FastifyInstance, options: OidcRoutesOptions): void {
  const site = new URL(options.origin.origin);
  const callback = new URL(`${OIDC_PATH}/callback`, site);
  registerSignInFacts(server, options.origin, {
    provider: options.provider,
    owned: async () => (await options.store.ownerClaimed()).ownerClaimed,
  });
  server.get(`${OIDC_PATH}/start`, async (request, reply) => {
    const query = navigation(request, reply, options.origin, 'start').searchParams;
    if (!options.logins.admitStart()) return refuse(reply, site, 'busy');
    const returnTo = onSite(query.get('return_to'), site);
    const pending = options.logins.begin(presentedLogin(requestHeaders(request)), returnTo);
    if (!pending) return refuse(reply, site, 'busy', returnTo);
    let target: URL;
    try {
      target = await options.client.authorize(callback, pending.login, query.get('prompt') === 'login');
    } catch {
      options.logins.drop(pending.key);
      return refuse(reply, site, 'unavailable', returnTo);
    }
    return reply.code(303).header('Set-Cookie', loginCookie(pending.key)).header('Location', target.href).send();
  });
  server.get(`${OIDC_PATH}/callback`, async (request, reply) => {
    const url = navigation(request, reply, options.origin, 'callback');
    const login = options.logins.take(presentedLogin(requestHeaders(request)), url.searchParams.getAll('state'));
    if (!login) return refuse(reply, site, 'expired');
    reply.header('Set-Cookie', loginCookie('', true));
    const identity: Identity | undefined = await options.client.identify(url, login).catch(() => undefined);
    if (!identity) return refuse(reply, site, 'failed', login.returnTo);
    const known = storedIdentity(identity);
    if (!known) return refuse(reply, site, 'failed', login.returnTo);
    let grant: Grant | SignInReason;
    try {
      grant = await options.sessions.open(known, options.claim);
    } catch (error) {
      return refuse(reply, site, issueFailure(error), login.returnTo);
    }
    if (typeof grant === 'string') return refuse(reply, site, grant, login.returnTo);
    reply.header('Set-Cookie', [loginCookie('', true), options.sessionCookie(grant.cookie)]);
    return reply.code(303).header('Location', login.returnTo).send();
  });
}
