import type { LocalSessionOptions, OriginAccess, SessionIngress } from '../adapters/inbound/http/session/index.js';
import { createLocalSession } from '../adapters/inbound/http/session/index.js';
import type { LocalSessionStore } from '../ports/local-session.js';
import type { AccessStore } from '../ports/access.js';
import type { OidcSettings } from '../adapters/inbound/http/session/oidc-client.js';
/** Programmatic clients retain explicit pairing unless automatic access is chosen. */
export function captureLocalAccess(value: unknown): 'paired' | 'automatic' {
  if (value === undefined || value === 'paired') return 'paired';
  if (value === 'automatic') return value;
  throw new TypeError('Invalid local access profile');
}
/** Local unless network access (decision 032) is chosen explicitly. */
export function captureOriginAccess(value: unknown): OriginAccess {
  if (value === undefined || value === 'local') return 'local';
  if (value === 'network') return value;
  throw new TypeError('Invalid origin access');
}
/** The metadata owner is already open/exclusive before credential restoration. */
export async function openApplicationSession(
  externalOrigin: string,
  mode: 'paired' | 'automatic',
  store: LocalSessionStore,
  historical?: Pick<LocalSessionOptions, 'readOnly' | 'cookieName' | 'restoredBackup' | 'liveOrigin'>,
  reach: {
    readonly access?: OriginAccess | undefined;
    readonly ingress?: SessionIngress | undefined;
    readonly oidc?: { readonly settings: OidcSettings };
    /** Decision 077: users, sessions and tokens; a history viewer has none. */
    readonly accounts?: AccessStore | undefined;
  } = {},
) {
  const automatic = mode === 'automatic' ? { initial: await store.load(), store } : undefined;
  // The loopback profile's implicit owner exists before anything can ask for a token (decision 077).
  const localOwner = await implicitOwner(reach.accounts, reach.oidc !== undefined);
  return createLocalSession({
    ...historical,
    externalOrigin,
    ...(reach.access ? { access: reach.access } : {}),
    ...(reach.ingress ? { ingress: reach.ingress } : {}),
    ...(automatic ? { automatic } : {}),
    ...(reach.oidc ? { oidc: reach.oidc } : {}),
    ...(reach.accounts ? { accounts: { store: reach.accounts, ...(localOwner ? { localOwner } : {}) } } : {}),
  });
}
async function implicitOwner(accounts: AccessStore | undefined, oidc: boolean) {
  if (!accounts) return undefined;
  const now = new Date().toISOString();
  if (!oidc) return accounts.ensureLocalOwner(now);
  await accounts.dropLocalManage(now);
  return undefined;
}
