/** Decision 082: Beetle Lab as the OAuth authorization server of its own `/mcp`. */
import type { FastifyInstance, FastifyRequest, onRequestAsyncHookHandler } from 'fastify';
import type { AccessStore } from '../../../../ports/access.js';
import { OAUTH_PATHS } from './addresses.js';
import type { OAuthAddresses } from './addresses.js';
import { authorize } from './authorize.js';
import { Clients } from './clients.js';
import { registerConsentRoutes } from './consent.js';
import { gate, GateFull } from './gate.js';
import { Authorizations } from './pending.js';
import { register } from './register.js';
import { expectedSource, oauthError, parameters } from './reply.js';
import { Rotations } from './rotations.js';
import { Seal } from './seal.js';
import { token } from './token.js';

export { oauthAddresses } from './addresses.js';

export interface OAuthOptions {
  readonly store: AccessStore;
  readonly addresses: OAuthAddresses;
  /** The session guard, for the consent page's operations. */
  readonly authorize: onRequestAsyncHookHandler;
}
function registerMetadata(server: FastifyInstance, addresses: OAuthAddresses, path: string): void {
  const { issuer, resource, site } = addresses;
  const protectedResource = {
    resource,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    resource_name: 'Beetle Lab',
  };
  const authorizationServer = {
    issuer,
    authorization_endpoint: `${site}${OAUTH_PATHS.authorize}`,
    token_endpoint: `${issuer}${OAUTH_PATHS.token}`,
    registration_endpoint: `${issuer}${OAUTH_PATHS.register}`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    authorization_response_iss_parameter_supported: true,
  };
  const serve = (url: string, document: object) =>
    server.get(url, async (request, reply) =>
      expectedSource(request, addresses)
        ? reply.header('Cache-Control', 'no-store').send(document)
        : oauthError(reply, 403, 'invalid_request', 'Host or Origin not allowed'),
    );
  serve(OAUTH_PATHS.resourceMetadata, protectedResource);
  serve(`${OAUTH_PATHS.resourceMetadata}${path}`, protectedResource);
  serve(OAUTH_PATHS.serverMetadata, authorizationServer);
}
const elsewhere = (request: FastifyRequest, options: OAuthOptions) => !expectedSource(request, options.addresses);
const notAllowed = (reply: Parameters<typeof oauthError>[0]) =>
  oauthError(reply, 403, 'invalid_request', 'Host or Origin not allowed');
interface Parts {
  readonly waiting: Authorizations;
  readonly clients: Clients;
  readonly queued: ReturnType<typeof gate>;
}
/** Answers in OAuth's form when too many are waiting; a client keeps its tokens and asks again. */
async function answered(reply: Parameters<typeof oauthError>[0], work: () => Promise<unknown>): Promise<unknown> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof GateFull)) throw error;
    return oauthError(reply, 503, 'temporarily_unavailable', 'Try again in a moment');
  }
}
/**
 * No call here is counted. Behind a proxy every caller can have one address, so a shared count would let a stranger
 * turn people away; nothing is stored for a caller without a credential, and no secret is short enough to guess.
 */
function registerEndpoints(server: FastifyInstance, options: OAuthOptions, parts: Parts): void {
  const rotations = new Rotations(() => performance.now());
  const context = { store: options.store, addresses: options.addresses, ...parts, rotations };
  server.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) =>
    done(null, body),
  );
  server.post(OAUTH_PATHS.register, { bodyLimit: 8192 }, async (request, reply) =>
    elsewhere(request, options) ? notAllowed(reply) : register(parts.clients, request.body, reply),
  );
  server.post(OAUTH_PATHS.token, { bodyLimit: 8192 }, async (request, reply) => {
    if (elsewhere(request, options)) return notAllowed(reply);
    const form = typeof request.body === 'string' ? parameters(request.body) : undefined;
    return answered(reply, () => token(context, form, reply));
  });
  server.get(OAUTH_PATHS.authorize, async (request, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    if (elsewhere(request, options)) return notAllowed(reply);
    const at = request.url.indexOf('?');
    const query = parameters(at < 0 ? '' : request.url.slice(at + 1));
    return answered(reply, () => authorize(context, query, reply));
  });
}
export function registerOAuth(server: FastifyInstance, options: OAuthOptions, mcpPath: string): void {
  const seal = new Seal();
  const waiting = new Authorizations(() => performance.now(), seal);
  // Anyone's lookups wait their turn; the consent page's come from a signed-in person and do not.
  const queued = gate();
  const clients = new Clients((id) => queued(() => options.store.getClient(id)), seal);
  const consenting = new Clients((id) => options.store.getClient(id), seal);
  server.register(async (scoped) => {
    registerMetadata(scoped, options.addresses, mcpPath);
    registerEndpoints(scoped, options, { waiting, clients, queued });
  });
  registerConsentRoutes(server, {
    authorize: options.authorize,
    addresses: options.addresses,
    waiting,
    clients: consenting,
  });
}
