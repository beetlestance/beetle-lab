import type { FastifyInstance } from 'fastify';
import type { OidcOwnerRecord, OidcOwnerStore } from '../../../../ports/oidc-owner.js';
import type { ExternalOrigin } from './headers.js';
import { oidcClient } from './oidc-client.js';
import type { OidcClient, OidcSettings } from './oidc-client.js';
import { PendingLogins } from './oidc-login.js';
import { OidcOwnerGate } from './oidc-owner.js';
import type { OwnerAccount } from './oidc-owner.js';
import { registerOidcRoutes } from './oidc-routes.js';
import type { OidcRoutesOptions } from './oidc-routes.js';
import type { SessionClocks } from './state.js';

export interface OidcAccessOptions {
  readonly settings: OidcSettings;
  readonly owners: OidcOwnerStore;
  readonly initialOwner: OidcOwnerRecord;
}
export interface OidcAccess {
  /** Digest scope: sessions belong to this issuer and client (decision 058). */
  readonly scope: string;
  account(): OwnerAccount | undefined;
  register(server: FastifyInstance, session: Pick<OidcRoutesOptions, 'signIn' | 'sessionCookie'>): void;
  close(): void;
}

/** Network access with an HTTPS origin and persisted sessions only; anything else is a composition error. */
export function openOidcAccess(
  options: OidcAccessOptions,
  origin: ExternalOrigin,
  persisted: boolean,
  clocks: SessionClocks,
): OidcAccess {
  const { settings } = options;
  if (!persisted) throw new TypeError('OIDC access needs a persisted session');
  if (!origin.secure || settings.issuer.protocol !== 'https:') throw new TypeError('OIDC access needs HTTPS');
  const owners = new OidcOwnerGate(
    options.owners,
    options.initialOwner,
    { issuer: settings.issuer.href, ownerEmail: settings.ownerEmail },
    clocks.wallNow,
  );
  const logins = new PendingLogins(clocks.monotonicNow);
  const client: OidcClient = oidcClient(settings);
  return Object.freeze({
    scope: `oidc ${settings.issuer.href} ${settings.clientId}`,
    account: () => owners.account(),
    register: (server: FastifyInstance, session: Pick<OidcRoutesOptions, 'signIn' | 'sessionCookie'>) =>
      registerOidcRoutes(server, { origin, client, provider: settings.issuer.host, owners, logins, ...session }),
    close: () => logins.clear(),
  });
}
