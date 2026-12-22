import type { FastifyInstance } from 'fastify';
import type { AccessStore } from '../../../../ports/access.js';
import type { ExternalOrigin } from './headers.js';
import { oidcClient } from './oidc-client.js';
import type { OidcClient, OidcSettings } from './oidc-client.js';
import { PendingLogins } from './oidc-login.js';
import { registerOidcRoutes } from './oidc-routes.js';
import type { OidcRoutesOptions } from './oidc-routes.js';
import type { SessionClocks } from './state.js';
import { UserSessions } from './user-sessions.js';
import { MachineTokenVerifier } from '../access/machine-token.js';

export interface OidcAccessOptions {
  readonly settings: OidcSettings;
}
export interface OidcAccess {
  /** Digest scope: sessions belong to this issuer and client (decision 058). */
  readonly scope: string;
  readonly sessions: UserSessions;
  /** Decision 077: verifies provider-issued bearer tokens for this installation's audience. */
  readonly verifier: MachineTokenVerifier | undefined;
  register(server: FastifyInstance, session: Pick<OidcRoutesOptions, 'sessionCookie'>): void;
  close(): void;
}

/** Network access with an HTTPS origin only; anything else is a composition error. */
export function openOidcAccess(
  options: OidcAccessOptions,
  store: AccessStore,
  origin: ExternalOrigin,
  clocks: SessionClocks,
): OidcAccess {
  const { settings } = options;
  if (!origin.secure || settings.issuer.protocol !== 'https:') throw new TypeError('OIDC access needs HTTPS');
  const logins = new PendingLogins(clocks.monotonicNow);
  const client: OidcClient = oidcClient(settings);
  const scope = `oidc ${settings.issuer.href} ${settings.clientId}`;
  const sessions = new UserSessions(store, scope, clocks.wallNow);
  const claim = { issuer: settings.issuer.href, email: settings.ownerEmail };
  return Object.freeze({
    scope,
    sessions,
    verifier:
      settings.apiAudience === undefined
        ? undefined
        : new MachineTokenVerifier(() => client.provider(), settings.apiAudience, clocks.wallNow),
    register: (server: FastifyInstance, session: Pick<OidcRoutesOptions, 'sessionCookie'>) =>
      registerOidcRoutes(server, {
        origin,
        client,
        provider: settings.issuer.host,
        store,
        sessions,
        claim,
        logins,
        ...session,
      }),
    close: () => logins.clear(),
  });
}
