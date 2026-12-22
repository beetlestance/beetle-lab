import { randomBytes } from 'node:crypto';
import type { BrowserSession } from '@beetle/contracts/api';
import type { Principal } from '../../../../domain/access/index.js';
import type { AccessStore, Identity, OwnerClaim } from '../../../../ports/access.js';
import { ApiFault } from '../api-errors.js';
import type { SignInReason } from './oidc-login.js';
import type { Grant } from './state.js';
import { cookieDigest } from './state.js';

const SESSION_MS = 8 * 60 * 60_000;
const secret = () => randomBytes(32).toString('base64url');
const COOKIE = /^[A-Za-z0-9_-]{43}$/;

/**
 * Decision 077: browser sessions of an OIDC installation, one row per browser in the metadata store, bound to a user
 * id. The principal (roles, grants) is read afresh on every request, so a role change or a disabled user takes
 * effect on the next call. Only the cookie's digest is stored.
 */
export class UserSessions {
  constructor(
    private readonly store: AccessStore,
    /** Separates this provider's cookie digests from any other access mode's. */
    private readonly scope: string,
    private readonly wallNow: () => number,
  ) {}
  async open(identity: Identity, claim: OwnerClaim): Promise<Grant | SignInReason> {
    const cookie = secret();
    const csrfToken = secret();
    const now = this.wallNow();
    const expiresAt = new Date(now + SESSION_MS).toISOString();
    const result = await this.store.signIn(
      identity,
      claim,
      { digest: cookieDigest(cookie, this.scope), csrfToken, expiresAt },
      new Date(now).toISOString(),
    );
    if ('refused' in result) return result.refused;
    return { cookie, view: { scope: 'local-admin', expiresAt, csrfToken, accessMode: 'oidc' } };
  }
  async authenticate(cookie: string | undefined): Promise<{ view: BrowserSession; principal: Principal }> {
    if (cookie === undefined || !COOKIE.test(cookie)) throw new ApiFault('unpaired');
    const record = await this.store.authSession(
      cookieDigest(cookie, this.scope),
      new Date(this.wallNow()).toISOString(),
    );
    if (!record?.session) throw new ApiFault('unpaired');
    const { name, email } = record;
    return {
      principal: { ...record, via: 'session' },
      view: {
        scope: 'local-admin',
        expiresAt: record.session.expiresAt,
        csrfToken: record.session.csrfToken,
        accessMode: 'oidc',
        account: { name, email },
      },
    };
  }
  /** Idempotent: a cookie that no session matches is already signed out. */
  async logout(cookie: string | undefined): Promise<void> {
    if (cookie !== undefined && COOKIE.test(cookie)) await this.store.logout(cookieDigest(cookie, this.scope));
  }
}
