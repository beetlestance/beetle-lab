/** Decision 082: Beetle Lab as the OAuth authorization server of its own `/mcp`. */
import type { FastifyInstance, FastifyRequest, onRequestAsyncHookHandler } from 'fastify';
import type { AccessStore } from '../../../../ports/access.js';
import { clientAddress } from '../session/index.js';
import type { SessionIngress } from '../session/index.js';
import { requestHeaders } from '../session/headers.js';
import { OAUTH_PATHS } from './addresses.js';
import type { OAuthAddresses } from './addresses.js';
import { authorize } from './authorize.js';
import { registerConsentRoutes } from './consent.js';
import { Authorizations, CallLimit } from './pending.js';
import { register } from './register.js';
import { expectedSource, oauthError, parameters } from './reply.js';
import { token } from './token.js';

export { oauthAddresses } from './addresses.js';

export interface OAuthOptions {
  readonly store: AccessStore;
  readonly addresses: OAuthAddresses;
  readonly ingress: SessionIngress;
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
/** Admits a call that needs no credential: the right address, and not too many of them. */
function admit(options: OAuthOptions, limit: CallLimit, request: FastifyRequest): [number, string, string] | undefined {
  if (!expectedSource(request, options.addresses)) return [403, 'invalid_request', 'Host or Origin not allowed'];
  const client = clientAddress(request, requestHeaders(request), options.ingress);
  return limit.admit(client) ? undefined : [429, 'temporarily_unavailable', 'Too many requests; wait a minute'];
}
function registerEndpoints(server: FastifyInstance, options: OAuthOptions, waiting: Authorizations): void {
  const clock = () => performance.now();
  const registrations = new CallLimit(clock, 10, 60);
  const sign = new CallLimit(clock, 30, 300);
  const exchanges = new CallLimit(clock, 60, 600);
  const context = { store: options.store, addresses: options.addresses, waiting };
  server.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) =>
    done(null, body),
  );
  server.post(OAUTH_PATHS.register, { bodyLimit: 8192 }, async (request, reply) => {
    const no = admit(options, registrations, request);
    return no ? oauthError(reply, ...no) : register(options.store, request.body, reply);
  });
  server.post(OAUTH_PATHS.token, { bodyLimit: 8192 }, async (request, reply) => {
    const no = admit(options, exchanges, request);
    if (no) return oauthError(reply, ...no);
    return token(context, typeof request.body === 'string' ? parameters(request.body) : undefined, reply);
  });
  server.get(OAUTH_PATHS.authorize, async (request, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    const no = admit(options, sign, request);
    if (no) return oauthError(reply, ...no);
    const at = request.url.indexOf('?');
    return authorize(context, parameters(at < 0 ? '' : request.url.slice(at + 1)), reply);
  });
}
export function registerOAuth(server: FastifyInstance, options: OAuthOptions, mcpPath: string): void {
  const waiting = new Authorizations(() => performance.now());
  server.register(async (scoped) => {
    registerMetadata(scoped, options.addresses, mcpPath);
    registerEndpoints(scoped, options, waiting);
  });
  registerConsentRoutes(server, { authorize: options.authorize, addresses: options.addresses, waiting });
}
