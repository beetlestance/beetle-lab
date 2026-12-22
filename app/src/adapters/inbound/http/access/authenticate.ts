import type { Principal } from '../../../../domain/access/index.js';
import type { AccessStore } from '../../../../ports/access.js';
import { ApiFault } from '../api-errors.js';
import { parseBearer, tokenDigest } from './bearer.js';
import type { MachineTokenVerifier } from './machine-token.js';

const FAILURES_PER_MINUTE = 60;
const iso = (ms: number): string => new Date(ms).toISOString();
/** Failures in the current minute; `blocked` is read before any lookup so a flood costs nothing. */
class Failures {
  private start = Number.NEGATIVE_INFINITY;
  private count = 0;
  constructor(private readonly now: () => number) {}
  private roll(): void {
    const now = this.now();
    if (now - this.start >= 60_000) {
      this.start = now;
      this.count = 0;
    }
  }
  blocked(): boolean {
    this.roll();
    return this.count >= FAILURES_PER_MINUTE;
  }
  add(): void {
    this.roll();
    this.count += 1;
  }
}

/**
 * Decision 077: who a bearer is. A Lab token is looked up by its digest; a provider token is verified
 * first, then mapped to a user (issuer and subject) or a registered service account. Failed attempts, a valid but
 * unregistered provider token included, share one window (behind the bundled proxy every peer looks alike); once it is
 * full every bearer answers `rate_limited` before any lookup or signature check.
 */
export class BearerAuthenticator {
  private readonly failures: Failures;
  constructor(
    private readonly store: AccessStore,
    private readonly verifier: MachineTokenVerifier | undefined,
    private readonly wallNow: () => number,
  ) {
    this.failures = new Failures(() => performance.now());
  }
  async authenticate(header: string | undefined): Promise<Principal> {
    if (this.failures.blocked()) throw new ApiFault('rate_limited');
    const bearer = parseBearer(header);
    const now = iso(this.wallNow());
    if (bearer?.kind === 'lab') {
      const record = await this.store.authToken(tokenDigest(bearer.token), now);
      if (record) return { ...record, via: 'token' };
    } else if (bearer?.kind === 'jwt' && this.verifier) {
      const claims = await this.verifier.verify(bearer.token);
      if (claims) {
        const record = await this.store.authMachine(claims, now);
        if (record) return { ...record, via: 'idp_token' };
        // A valid provider token nobody registered is noted for an admin and refused, and counts as a failure.
        this.failures.add();
        throw new ApiFault('forbidden');
      }
    }
    this.failures.add();
    throw new ApiFault('token_invalid');
  }
}
