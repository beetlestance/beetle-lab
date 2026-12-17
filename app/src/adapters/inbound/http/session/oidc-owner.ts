import type { OidcOwner, OidcOwnerRecord, OidcOwnerStore } from '../../../../ports/oidc-owner.js';
import { captureOidcOwnerRecord, emailText } from '../../../../domain/oidc-owner/index.js';
import type { Identity } from './oidc-client.js';
import type { SignInReason } from './oidc-login.js';

/** The signed-in owner as the session view shows it; provider display values only. */
export interface OwnerAccount {
  readonly name: string | null;
  readonly email: string | null;
}
const sameEmail = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

function cleanEmail(value: unknown): string | null {
  return emailText(value) ? value : null;
}
function cleanName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\p{Cc}/gu, '').trim();
  return text ? text.slice(0, 256) : undefined;
}
function displayName(identity: Identity): string | null {
  const given = cleanName(identity.given_name);
  const family = cleanName(identity.family_name);
  const parts = [given, family].filter((part) => part !== undefined).join(' ');
  return cleanName(identity.name) ?? cleanName(parts) ?? cleanName(identity.preferred_username) ?? null;
}

/** The claimed owner's row after a sign-in: the same object unless the shown name or email moved. */
function refreshed(current: OidcOwner, identity: Identity): OidcOwner | SignInReason {
  if (identity.iss !== current.issuer || identity.sub !== current.subject) return 'not_owner';
  const email = cleanEmail(identity.email);
  const name = displayName(identity) ?? current.name;
  const latest = identity.email_verified === true && email !== null ? email : current.email;
  return name === current.name && latest === current.email ? current : { ...current, name, email: latest };
}

/**
 * Decision 058: who a verified ID token lets in. The owner is the issuer and subject that the first
 * verified sign-in with the configured owner email claimed. A claim made for another issuer or
 * owner email (the operator changed the configuration) no longer owns, so the next verified
 * sign-in with the configured email claims again. Nothing is stored for a refused account.
 */
export class OidcOwnerGate {
  private record: OidcOwnerRecord;
  private writing = false;
  constructor(
    private readonly store: OidcOwnerStore,
    initial: OidcOwnerRecord,
    private readonly configured: { readonly issuer: string; readonly ownerEmail: string },
    private readonly wallNow: () => number,
  ) {
    this.record = captureOidcOwnerRecord(initial);
  }
  private claimed(owner: OidcOwner | null): owner is OidcOwner {
    return (
      owner !== null &&
      owner.issuer === this.configured.issuer &&
      sameEmail(owner.ownerEmail, this.configured.ownerEmail)
    );
  }
  /** Whether this configuration's owner has signed in once. */
  owned(): boolean {
    return this.claimed(this.record.owner);
  }
  account(): OwnerAccount | undefined {
    const owner = this.record.owner;
    return this.claimed(owner) ? { name: owner.name, email: owner.email } : undefined;
  }
  /** Admits the owner, claiming or refreshing the stored row first; one decision at a time. */
  async admit(identity: Identity): Promise<SignInReason | undefined> {
    if (this.writing) return 'busy';
    this.writing = true;
    try {
      this.record = captureOidcOwnerRecord(await this.store.load());
      const next = this.decide(identity);
      if (typeof next === 'string') return next;
      if (next !== this.record.owner)
        this.record = captureOidcOwnerRecord(await this.store.save(this.record.version, next));
      return undefined;
    } catch {
      return 'unavailable';
    } finally {
      this.writing = false;
    }
  }
  /** The owner row to keep (the same object when unchanged), or the refusal. */
  private decide(identity: Identity): OidcOwner | SignInReason {
    // OIDC Core: a subject is at most 255 ASCII characters.
    if (typeof identity.sub !== 'string' || !/^[\x20-\x7e]{1,255}$/.test(identity.sub)) return 'failed';
    const current = this.record.owner;
    return this.claimed(current) ? refreshed(current, identity) : this.claim(identity);
  }
  /** Decision 058: the first claim needs the configured issuer and a verified owner email. */
  private claim(identity: Identity): OidcOwner | SignInReason {
    const email = cleanEmail(identity.email);
    if (identity.iss !== this.configured.issuer || email === null || !sameEmail(email, this.configured.ownerEmail))
      return 'not_owner';
    if (identity.email_verified !== true) return 'email_unverified';
    return {
      issuer: identity.iss,
      subject: identity.sub,
      ownerEmail: this.configured.ownerEmail,
      email,
      name: displayName(identity),
      claimedAt: new Date(this.wallNow()).toISOString(),
    };
  }
}
