import type { Principal } from '../../../../domain/access/index.js';
import type { AccessStore } from '../../../../ports/access.js';
import { ApiFault } from '../api-errors.js';
import { FixedWindow } from '../installation-status/capacity.js';
import { parseBearer, tokenDigest } from './bearer.js';
import type { MachineTokenVerifier } from './machine-token.js';

const FAILURES_PER_MINUTE = 60;
const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * Decision 077: who a bearer is. A Lab token is looked up by its digest; a provider token is verified
 * first, then mapped to a user (issuer and subject) or a registered service account. Failed attempts share one
 * fixed window (behind the bundled proxy every peer looks alike), so a flood answers `rate_limited` cheaply.
 */
export class BearerAuthenticator {
  private readonly failures = new FixedWindow(FAILURES_PER_MINUTE, 60_000);
  constructor(
    private readonly store: AccessStore,
    private readonly verifier: MachineTokenVerifier | undefined,
    private readonly wallNow: () => number,
  ) {}
  async authenticate(header: string | undefined): Promise<Principal> {
    const bearer = parseBearer(header);
    const now = iso(this.wallNow());
    if (bearer?.kind === 'lab') {
      const record = await this.store.authToken(tokenDigest(bearer.token), now);
      if (record) return { ...record, via: 'token' };
    } else if (bearer?.kind === 'jwt' && this.verifier) {
      const claims = await this.verifier.verify(bearer.token);
      if (claims) {
        const record = await this.store.authMachine(claims, now);
        // A valid provider token nobody registered is noted for an admin and refused, not "invalid".
        if (!record) throw new ApiFault('forbidden');
        return { ...record, via: 'idp_token' };
      }
    }
    this.failures.admit();
    throw new ApiFault('token_invalid');
  }
}
