/**
 * Decision 082: where the authorization server is. Everything a client calls is on the MCP origin, the address it
 * uses; only the page a person signs in on is on the external origin. Both come from configuration, never from a
 * request.
 */
export const OAUTH_PATHS = {
  authorize: '/oauth/authorize',
  token: '/oauth/token',
  register: '/oauth/register',
  resourceMetadata: '/.well-known/oauth-protected-resource',
  serverMetadata: '/.well-known/oauth-authorization-server',
} as const;
export const CONSENT_PATH = '/connect';

export interface OAuthAddresses {
  /** The issuer identifier, as sent in `iss`. */
  readonly issuer: string;
  /** The protected resource: what a token is issued for. */
  readonly resource: string;
  readonly resourceMetadata: string;
  /** The external origin: sign-in and consent happen here. */
  readonly site: string;
}
export function oauthAddresses(externalOrigin: string, mcpOrigin: string, mcpPath: string): OAuthAddresses {
  const issuer = new URL(mcpOrigin).origin;
  return Object.freeze({
    issuer,
    resource: `${issuer}${mcpPath}`,
    resourceMetadata: `${issuer}${OAUTH_PATHS.resourceMetadata}${mcpPath}`,
    site: new URL(externalOrigin).origin,
  });
}
