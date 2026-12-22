import type { Principal } from '../../../../domain/access/index.js';
import type { AccessStore, MachineClaims } from '../../../../ports/access.js';
import { ApiFault } from '../api-errors.js';
import { parseBearer, tokenDigest } from './bearer.js';
import type { MachineTokenVerifier, VerifiedClaims } from './machine-token.js';

const FAILURES_PER_MINUTE = 60;
const SAME_BAD_TOKEN = 5;
const MAX_TRACKED = 10_000;
const MAX_VERIFIED = 1_000;
const WINDOW_MS = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();

/** Failures per key in a fixed one-minute window; the table is bounded, oldest entries first. */
class Failures {
  private readonly windows = new Map<string, { start: number; count: number }>();
  constructor(
    private readonly now: () => number,
    private readonly limit: number,
  ) {}
  private current(key: string): { start: number; count: number } | undefined {
    const found = this.windows.get(key);
    if (found && this.now() - found.start >= WINDOW_MS) {
      this.windows.delete(key);
      return undefined;
    }
    return found;
  }
  blocked(key: string): boolean {
    return (this.current(key)?.count ?? 0) >= this.limit;
  }
  add(key: string): void {
    const found = this.current(key);
    if (found) {
      found.count += 1;
      return;
    }
    if (this.windows.size >= MAX_TRACKED) this.windows.delete(this.windows.keys().next().value as string);
    this.windows.set(key, { start: this.now(), count: 1 });
  }
}

/** Who is asking, and whether this is the stream's own re-check of a request that was already admitted. */
export interface Caller {
  readonly client: string;
  readonly recheck: boolean;
}
interface Verified {
  readonly claims: MachineClaims;
  readonly expiresAt: number;
}

/**
 * Decision 077: who a bearer is. A Lab token is looked up by its digest (one indexed read, never limited: a guess
 * cannot succeed against 256 random bits). A provider token is verified first, then mapped to a user (issuer and
 * subject) or a registered service account. Verification and malformed values are the costly or abusive part, so
 * failures are counted per client address (the one the backend can trust, see `clientAddress`): a client with 60 failures
 * in a minute gets `rate_limited` for provider tokens and malformed values until the minute ends, and nobody else is
 * affected. The same bad token five times in a minute is refused without verification, from anyone. A provider token
 * that verified is remembered until its expiry so a client that has been limited can still use it, and the stream's
 * re-check never counts against, or waits on, the limiter.
 */
export class BearerAuthenticator {
  private readonly failures: Failures;
  private readonly repeats: Failures;
  private readonly verified = new Map<string, Verified>();
  constructor(
    private readonly store: AccessStore,
    private readonly verifier: MachineTokenVerifier | undefined,
    private readonly wallNow: () => number,
  ) {
    const clock = (): number => performance.now();
    this.failures = new Failures(clock, FAILURES_PER_MINUTE);
    this.repeats = new Failures(clock, SAME_BAD_TOKEN);
  }
  async authenticate(header: string | undefined, caller: Caller): Promise<Principal> {
    const bearer = parseBearer(header);
    const now = iso(this.wallNow());
    if (bearer?.kind === 'lab') {
      const record = await this.store.authToken(tokenDigest(bearer.token), now);
      if (record) return { ...record, via: 'token' };
      throw new ApiFault('token_invalid');
    }
    if (bearer?.kind === 'jwt' && this.verifier) return this.provider(bearer.token, caller, now);
    if (!caller.recheck && this.failures.blocked(caller.client)) throw new ApiFault('rate_limited');
    this.reject(caller, undefined);
    throw new ApiFault('token_invalid');
  }
  private async provider(token: string, caller: Caller, now: string): Promise<Principal> {
    const digest = tokenDigest(token);
    const claims = this.remembered(digest) ?? (await this.verify(token, digest, caller));
    const record = await this.store.authMachine(claims, now);
    if (record) return { ...record, via: 'idp_token' };
    // A valid provider token nobody registered is noted for an admin and refused, and counts as a failure.
    this.reject(caller, undefined);
    throw new ApiFault('forbidden');
  }
  private async verify(token: string, digest: string, caller: Caller): Promise<MachineClaims> {
    if (!caller.recheck && (this.failures.blocked(caller.client) || this.repeats.blocked(digest)))
      throw new ApiFault('rate_limited');
    const result = await this.verifier!.verify(token);
    if (!result) {
      this.reject(caller, digest);
      throw new ApiFault('token_invalid');
    }
    return this.remember(digest, result);
  }
  private reject(caller: Caller, digest: string | undefined): void {
    if (caller.recheck) return;
    this.failures.add(caller.client);
    if (digest !== undefined) this.repeats.add(digest);
  }
  private remembered(digest: string): MachineClaims | undefined {
    const found = this.verified.get(digest);
    if (found && found.expiresAt > this.wallNow()) return found.claims;
    this.verified.delete(digest);
    return undefined;
  }
  private remember(digest: string, result: VerifiedClaims): MachineClaims {
    if (this.verified.size >= MAX_VERIFIED) this.verified.delete(this.verified.keys().next().value as string);
    const { expiresAt, ...claims } = result;
    this.verified.set(digest, { claims, expiresAt });
    return claims;
  }
}
