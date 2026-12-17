import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AutomationTokenGrant, AutomationTokenStatus } from '@beetle/contracts/api';
import type {
  AutomationTokenRecord,
  AutomationTokenStore,
  StoredAutomationToken,
} from '../../../../ports/automation-token.js';
import { ApiFault } from '../api-errors.js';

/** SHA-256 of the token, base64url: the only form of the token that persists. */
function tokenDigest(token: string): Buffer {
  return createHash('sha256').update(token, 'ascii').digest();
}
/** `Bearer <43 base64url characters>`, the scheme in any case, nothing else. */
function bearer(header: string | undefined): string | undefined {
  return header === undefined ? undefined : /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header)?.[1];
}

/**
 * Decision 059: the installation's one automation token. Holds the stored digest in memory and
 * writes it through compare-and-swap; one write at a time. Without an initial record, and after a
 * write whose outcome is unknown, it reads the row before it admits or changes anything. No timers, IO of its own or logs.
 */
export class AutomationTokens {
  private record: AutomationTokenRecord | undefined;
  private writing = false;
  private closed = false;
  constructor(
    private readonly store: AutomationTokenStore,
    initial: AutomationTokenRecord | undefined,
    private readonly wallNow: () => number,
  ) {
    this.record = initial;
  }
  async status(): Promise<AutomationTokenStatus> {
    return view((await this.current()).token);
  }
  /** A new token replaces any previous one; the plaintext leaves only in this reply. */
  async create(): Promise<AutomationTokenGrant> {
    const token = randomBytes(32).toString('base64url');
    const stored = {
      tokenSha256: tokenDigest(token).toString('base64url'),
      createdAt: new Date(this.wallNow()).toISOString(),
    };
    await this.write(stored);
    return { token, createdAt: stored.createdAt };
  }
  async remove(): Promise<AutomationTokenStatus> {
    return view(await this.write(null));
  }
  /** Throws `token_invalid` unless the header carries the current token; compared in constant time. */
  async authenticate(header: string | undefined): Promise<void> {
    const presented = bearer(header);
    const stored = (await this.current()).token;
    if (presented === undefined || stored === null) throw new ApiFault('token_invalid');
    if (!timingSafeEqual(tokenDigest(presented), Buffer.from(stored.tokenSha256, 'base64url')))
      throw new ApiFault('token_invalid');
  }
  close(): void {
    this.closed = true;
    this.record = undefined;
  }
  private async current(): Promise<AutomationTokenRecord> {
    if (this.closed) throw new ApiFault('token_invalid');
    this.record ??= await this.store.load();
    return this.record;
  }
  private async write(token: StoredAutomationToken | null): Promise<StoredAutomationToken | null> {
    if (this.writing) throw new ApiFault('conflict');
    this.writing = true;
    try {
      const { version } = await this.current();
      this.record = undefined;
      const saved = await this.store.save(version, token);
      if (!this.closed) this.record = saved;
      return saved.token;
    } finally {
      this.writing = false;
    }
  }
}
function view(token: StoredAutomationToken | null): AutomationTokenStatus {
  return { configured: token !== null, createdAt: token?.createdAt ?? null };
}
