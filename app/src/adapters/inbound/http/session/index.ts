import { AutomaticSessions } from './automatic.js';
import type { LocalSessionRecord, LocalSessionStore } from '../../../../ports/local-session.js';
import type { AccessStore } from '../../../../ports/access.js';
import type { Principal, PrincipalRecord } from '../../../../domain/access/index.js';
import { performance } from 'node:perf_hooks';
import type { FastifyInstance, FastifyRequest, onRequestAsyncHookHandler } from 'fastify';
import { encodeJson } from '@beetle/contracts';
import { apiMessageSchemas, apiOperations } from '@beetle/contracts/api';
import type { PairBrowserRequest, RestoredBackup } from '@beetle/contracts/api';
import { ApiFault } from '../api-errors.js';
import { checkOrigin, externalOrigin, requestHeaders, sessionCookie, singleHeader } from './headers.js';
import { equalSecret, SessionAuthority } from './state.js';
import type { SessionClocks, Grant } from './state.js';
import type { OriginAccess } from './headers.js';
import { originRefusal } from './disclosure.js';
import type { SessionIngress } from './disclosure.js';
import { openOidcAccess } from './oidc-access.js';
import { registerSignInFacts } from './oidc-routes.js';
import type { OidcAccessOptions } from './oidc-access.js';
import { BearerAuthenticator } from '../access/authenticate.js';
import { enforce } from '../access/enforce.js';
import { routeNeed } from '@beetle/contracts/api';
import { isIP } from 'node:net';
import { isRecheck, sessionViewOf, setPrincipal, setSessionView } from '../access/context.js';
import { RELAY_HEADER, RELAY_MARK } from '../access/relay.js';
import { localSessionAuth, userSessionAuth } from './authentication.js';
import type { SessionAuth } from './authentication.js';

export type { SessionClocks } from './state.js';
export interface LocalSessionOptions {
  readonly externalOrigin: string;
  /** Network access (decision 032) also admits one canonical HTTPS origin on another host. */
  readonly access?: OriginAccess;
  /** Decision 035: how browsers reach the listener; `socket` (default) trusts only the TCP peer. */
  readonly ingress?: SessionIngress;
  readonly readOnly?: true;
  readonly cookieName?: string;
  /** Sealed-manifest backup identity of a historical viewer; never the restore time. */
  readonly restoredBackup?: RestoredBackup;
  readonly liveOrigin?: string;
  readonly automatic?: { readonly initial: LocalSessionRecord; readonly store: LocalSessionStore };
  /** Trusted test clocks only; cryptographic randomness is never injectable. */
  readonly clocks?: SessionClocks;
  /** Decisions 058 and 077: network access signs people in through OIDC. */
  readonly oidc?: OidcAccessOptions;
  /**
   * Decision 077: the access store (users, sessions, tokens). Absent for a history viewer, which admits one
   * read-only owner and no bearer. `localOwner` is the loopback profile's implicit owner.
   */
  readonly accounts?: { readonly store: AccessStore; readonly localOwner?: PrincipalRecord };
}
export interface LocalSession {
  /** Secret for explicit local startup output only. Never log through HTTP. */
  readonly bootstrapToken: string;
  readonly authorize: onRequestAsyncHookHandler;
  readonly registerRoutes: (server: FastifyInstance) => void;
  readonly close: () => void;
}
type OperationName = 'openLocalBrowserSession' | 'pairBrowserSession' | 'getBrowserSession' | 'logoutBrowserSession';

function routeSchema(name: OperationName) {
  const operation = apiOperations.find((candidate) => candidate.name === name)!;
  return {
    method: operation.method,
    url: operation.path,
    schema: {
      ...('request' in operation ? { body: apiMessageSchemas[operation.request] } : {}),
      response: { [operation.successStatus]: apiMessageSchemas[operation.response] },
    },
  };
}
function jsonObject(value: object): object {
  return JSON.parse(encodeJson(value, 1024)) as object;
}
function cookie(value: string, secure: boolean, name: string, clear = false): string {
  return `${name}=${value}; Path=/api/v2/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : 28800}${secure ? '; Secure' : ''}`;
}
function requestCookie(request: FastifyRequest, name: string): string | undefined {
  return sessionCookie(requestHeaders(request), name);
}
function checkExchange(
  headers: ReadonlyMap<string, readonly string[]>,
  name: 'x-beetle-pair' | 'x-beetle-local',
): void {
  const contentType = singleHeader(headers, 'content-type');
  if (
    singleHeader(headers, name) !== '1' ||
    !contentType ||
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)
  )
    throw new ApiFault('forbidden');
}

/** No listener, logging, CORS, timers or global hooks. Composition must pass
 * authorize explicitly to every protected route plugin before registering it.
 */
type OidcAccess = ReturnType<typeof openOidcAccess>;
/** The public session view: the session plus this installation's mode facts. */
function sessionView(options: LocalSessionOptions, liveOrigin: string | undefined, oidc: OidcAccess | undefined) {
  return (session: object) =>
    jsonObject({
      ...session,
      ...(options.readOnly ? { readOnly: true } : {}),
      ...(options.restoredBackup ? { restoredBackup: { ...options.restoredBackup } } : {}),
      ...(liveOrigin ? { liveOrigin } : {}),
      ...(options.automatic ? { accessMode: oidc ? 'oidc' : 'automatic' } : {}),
    });
}
/** A history viewer has no users: one read-only owner who can see everything the archive holds. */
const ARCHIVE_OWNER: PrincipalRecord = {
  kind: 'user',
  id: '00000000-0000-4000-8000-000000000000',
  name: null,
  email: null,
  installationRole: 'owner',
  defaultRole: 'none',
  grants: [],
};
function localPrincipal(options: LocalSessionOptions): Principal {
  return { ...(options.accounts?.localOwner ?? ARCHIVE_OWNER), via: 'local' };
}
/** Decision 058: with OIDC, a browser without a session must sign in rather than pair. */
function authenticator(authority: SessionAuthority, automatic: AutomaticSessions | undefined, oidc: boolean) {
  return (value: string | undefined, logoutReplay = false) => {
    try {
      return automatic ? automatic.authenticate(value, logoutReplay) : authority.authenticate(value);
    } catch (error) {
      throw oidc && error instanceof ApiFault && error.code === 'unpaired' ? new ApiFault('sign_in_required') : error;
    }
  };
}
export function createLocalSession(options: LocalSessionOptions): LocalSession {
  const origin = externalOrigin(options.externalOrigin, options.access);
  const name = cookieName(options);
  const liveOrigin = historyDestination(options, origin.origin);
  const clocks = options.clocks ?? { monotonicNow: () => performance.now(), wallNow: () => Date.now() };
  if (options.oidc && !options.accounts) throw new TypeError('OIDC access needs the access store');
  const oidc = options.oidc ? openOidcAccess(options.oidc, options.accounts!.store, origin, clocks) : undefined;
  const authority = new SessionAuthority(clocks, oidc?.scope);
  const automatic = options.automatic
    ? new AutomaticSessions(authority, options.automatic.store, options.automatic.initial)
    : undefined;
  const view = sessionView(options, liveOrigin, oidc);
  const authenticate = authenticator(authority, automatic, oidc !== undefined);
  const ingress = sessionIngress(options.ingress);
  const exchanges = { automatic: automatic !== undefined, oidc: oidc !== undefined };
  const sessions: SessionAuth = oidc
    ? userSessionAuth(oidc.sessions)
    : localSessionAuth(authenticate, localPrincipal(options));
  const bearer = options.accounts && new BearerAuthenticator(options.accounts.store, oidc?.verifier, clocks.wallNow);
  const guard = createGuard({ origin, ingress, name, authority, ...exchanges, sessions, bearer });
  const authorize = guard();
  const registerRoutes = (server: FastifyInstance): void => {
    if (oidc) oidc.register(server, { sessionCookie: (value) => cookie(value, origin.secure, name) });
    else registerSignInFacts(server, origin, undefined);
    server.route({
      ...routeSchema('openLocalBrowserSession'),
      onRequest: guard('local'),
      handler: async (_request, reply) => {
        let grant: Grant;
        try {
          grant = await automatic!.grant();
          automatic!.authenticate(grant.cookie);
        } catch (error) {
          throw localAccessError(error);
        }
        return reply.header('Set-Cookie', cookie(grant.cookie, origin.secure, name)).send(view(grant.view));
      },
    });
    server.route({
      ...routeSchema('pairBrowserSession'),
      onRequest: guard('pair'),
      handler: async (request, reply) => {
        const grant = authority.pair((request.body as PairBrowserRequest).bootstrapToken);
        return reply.header('Set-Cookie', cookie(grant.cookie, origin.secure, name)).send(view(grant.view));
      },
    });
    server.route({
      ...routeSchema('getBrowserSession'),
      onRequest: authorize,
      handler: async (request) => {
        const authenticated = sessionViewOf(request);
        return view(authenticated ?? (await sessions(requestCookie(request, name), false)).view);
      },
    });
    server.route({
      ...routeSchema('logoutBrowserSession'),
      onRequest: guard(undefined, true),
      handler: async (request, reply) => {
        if (oidc) await oidc.sessions.logout(requestCookie(request, name));
        else if (automatic) {
          try {
            await automatic.logout(requestCookie(request, name));
            automatic.confirmLogout();
          } catch (error) {
            throw localAccessError(error);
          }
        } else authority.logout(requestCookie(request, name));
        return reply.header('Set-Cookie', cookie('', origin.secure, name, true)).send(jsonObject({ loggedOut: true }));
      },
    });
  };
  return Object.freeze({
    bootstrapToken: authority.bootstrapToken,
    authorize,
    registerRoutes,
    close: () => [oidc, automatic, authority].forEach((owner) => owner?.close()),
  });
}
export { externalOrigin as captureLocalExternalOrigin, loopbackOrigin } from './headers.js';
export type { OriginAccess } from './headers.js';
export type { SessionIngress } from './disclosure.js';

function sessionIngress(value: unknown): SessionIngress {
  if (value === undefined || value === 'socket') return 'socket';
  if (value === 'loopback-proxy') return value;
  throw new TypeError('Invalid session ingress');
}

function localAccessError(error: unknown): unknown {
  return error instanceof ApiFault && error.code === 'unpaired' ? new ApiFault('storage_unavailable') : error;
}

function admitExchange(
  exchange: 'pair' | 'local',
  headers: ReadonlyMap<string, readonly string[]>,
  authority: SessionAuthority,
  modes: { readonly automatic: boolean; readonly oidc: boolean },
): void {
  const { automatic } = modes;
  checkExchange(headers, exchange === 'pair' ? 'x-beetle-pair' : 'x-beetle-local');
  // Decision 058: an OIDC installation starts a session only from a verified sign-in.
  if (exchange === 'local' && modes.oidc) throw new ApiFault('sign_in_required');
  if (exchange === 'local' && !automatic) throw new ApiFault('unpaired');
  if (exchange === 'pair' && automatic) throw new ApiFault('forbidden');
  try {
    authority.admitPair();
  } catch (error) {
    throw exchange === 'local' ? localAccessError(error) : error;
  }
}

function historyDestination(options: LocalSessionOptions, viewerOrigin: string): string | undefined {
  if (options.liveOrigin === undefined) return;
  if (!options.readOnly) throw new TypeError('Historical live destination only');
  const { origin } = externalOrigin(options.liveOrigin, 'network');
  if (origin === viewerOrigin) throw new TypeError('Historical live destination must differ from viewer origin');
  return origin;
}

function cookieName(options: LocalSessionOptions): string {
  if (options.readOnly !== undefined && options.readOnly !== true) throw new TypeError('Invalid session mode');
  if (!options.readOnly && options.cookieName !== undefined) throw new TypeError('Historical cookie only');
  if (!options.readOnly && options.restoredBackup !== undefined) throw new TypeError('Historical backup only');
  const name = options.cookieName ?? 'beetle_session';
  if (!/^[a-z0-9_]{1,64}$/.test(name)) throw new TypeError('Invalid cookie name');
  return name;
}

interface GuardOptions {
  origin: ReturnType<typeof externalOrigin>;
  ingress: SessionIngress;
  name: string;
  authority: SessionAuthority;
  automatic: boolean;
  oidc: boolean;
  sessions: SessionAuth;
  bearer: BearerAuthenticator | undefined;
}
type Headers = ReadonlyMap<string, readonly string[]>;
function checkRequestOrigin(request: FastifyRequest, headers: Headers, options: GuardOptions, mutation: boolean) {
  try {
    checkOrigin(headers, options.origin, mutation);
  } catch (error) {
    throw originRefusal(error, request, headers, options.origin, options.ingress);
  }
}
/** Deny by default: a route without a permission entry is refused, whoever asks. */
function permit(request: FastifyRequest, principal: Principal): void {
  setPrincipal(request, principal);
  const route = routeNeed(request.method, request.routeOptions.url);
  if (!route) throw new ApiFault('forbidden');
  enforce(principal, route, request);
}
/**
 * The address a failure limit is keyed on. Behind the bundled proxy (`loopback-proxy`) the TCP peer is always the
 * proxy, which sets `X-Beetle-Client` from its own socket and overwrites any client value; any other listener uses
 * its peer. `X-Forwarded-For` is never read.
 */
export function clientAddress(request: FastifyRequest, headers: Headers, ingress: SessionIngress): string {
  const named = ingress === 'loopback-proxy' ? headers.get('x-beetle-client') : undefined;
  const value = named?.length === 1 ? named[0] : undefined;
  return value !== undefined && isIP(value) !== 0 ? value : (request.raw.socket?.remoteAddress ?? 'unknown');
}
/**
 * Decisions 059 and 077: a request that carries `Authorization` is a bearer request and nothing else; its cookie is
 * never read. It needs no Origin or CSRF (no ambient credential) and keeps the exact Host and a matching Origin when
 * one is sent. Whether the route accepts a bearer at all is `tokenAccess` (decision 079).
 */
async function admitBearer(request: FastifyRequest, headers: Headers, options: GuardOptions): Promise<void> {
  const header = singleHeader(headers, 'authorization');
  if (!options.bearer) throw new ApiFault('token_invalid');
  const caller = { client: clientAddress(request, headers, options.ingress), recheck: isRecheck(request) };
  const principal = await options.bearer.authenticate(header, caller);
  // Decision 082: a connection's token is for the MCP server; presented to the API directly it is not a token at all.
  if (principal.connection && !equalSecret(singleHeader(headers, RELAY_HEADER), RELAY_MARK))
    throw new ApiFault('token_invalid');
  permit(request, principal);
}
function createGuard(options: GuardOptions) {
  return (exchange?: 'pair' | 'local', logoutReplay = false): onRequestAsyncHookHandler =>
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const headers = requestHeaders(request);
      const mutation = request.method !== 'GET' && request.method !== 'HEAD';
      const token = headers.has('authorization');
      checkRequestOrigin(request, headers, options, mutation && !token);
      if (token) {
        // Session exchanges never take a token, and a token never opens a session.
        if (exchange) throw new ApiFault('forbidden');
        return admitBearer(request, headers, options);
      }
      if (exchange) {
        admitExchange(exchange, headers, options.authority, options);
        return;
      }
      const authenticated = await admitSession(request, headers, options, logoutReplay);
      if (authenticated && mutation && !equalSecret(singleHeader(headers, 'x-beetle-csrf'), authenticated.csrfToken))
        throw new ApiFault('forbidden');
    };
}
/** The session's CSRF token once the browser session and its permission are admitted; undefined when there is none to sign out. */
async function admitSession(
  request: FastifyRequest,
  headers: Headers,
  options: GuardOptions,
  logoutReplay: boolean,
): Promise<{ csrfToken: string } | undefined> {
  try {
    const { view, principal } = await options.sessions(sessionCookie(headers, options.name), logoutReplay);
    setSessionView(request, view);
    if (logoutReplay) setPrincipal(request, principal);
    else permit(request, principal);
    return view;
  } catch (error) {
    // Signing out with a session that is already gone is a no-op that still clears the cookie.
    if (logoutReplay && options.oidc && error instanceof ApiFault && error.code === 'sign_in_required')
      return undefined;
    throw error;
  }
}
