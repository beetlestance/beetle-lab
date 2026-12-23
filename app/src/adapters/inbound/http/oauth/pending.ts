import type { Actor, OAuthClient } from '../../../../ports/access.js';
import type { TokenPermission } from '../../../../domain/access/index.js';
import { digestOf, secret } from './secrets.js';
import type { Seal } from './seal.js';

const REQUEST_MS = 10 * 60_000;
const CODE_MS = 60_000;
const MAX_CODES = 1024;
const MAX_ANSWERED = 4096;
/** The sign-in page returns a person to an address of at most 2048 characters, this one included. */
export const MAX_REQUEST = 1900;
const PURPOSE = 'request';

/** A validated authorization request, waiting for the person's answer. */
export interface Request {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string | undefined;
  readonly challenge: string;
}
/** What an approval gave, waiting to be exchanged once. */
export interface Approval {
  readonly request: Request;
  readonly client: OAuthClient;
  readonly actor: Actor;
  readonly userId: string;
  readonly permissions: readonly TokenPermission[];
  readonly expiresInDays: number;
}
interface Code {
  readonly approval: Approval;
  readonly deadline: number;
  /** Set once exchanged, so that a second use can revoke what the first one made. */
  used?: { connectionId: string };
}
function sweep<T>(table: Map<string, T>, deadline: (entry: T) => number, now: number): void {
  for (const [key, entry] of table) if (deadline(entry) <= now) table.delete(key);
}

/**
 * A waiting sign-in is not stored: it is the signed request the browser carries, so no number of them can make another
 * one busy. Only what signed-in people did is kept in memory, bounded, short-lived and gone at a restart.
 */
export class Authorizations {
  private readonly answered = new Map<string, number>();
  private readonly codes = new Map<string, Code>();
  constructor(
    private readonly now: () => number,
    private readonly seal: Seal,
  ) {}
  /** The text the consent page sends back, or undefined when the request is too long to carry. */
  open(request: Request): string | undefined {
    const sealed = this.seal.seal(PURPOSE, { ...request, deadline: this.now() + REQUEST_MS, nonce: secret() });
    return sealed.length > MAX_REQUEST ? undefined : sealed;
  }
  read(sealed: string): Request | undefined {
    const found = this.seal.open(PURPOSE, sealed) as (Request & { deadline: number }) | undefined;
    if (!found || found.deadline <= this.now() || this.answered.has(digestOf(sealed))) return undefined;
    const { clientId, redirectUri, state, challenge } = found;
    return { clientId, redirectUri, state, challenge };
  }
  /** Takes the request: it is answered once. */
  take(sealed: string): Request | undefined {
    const found = this.read(sealed);
    if (!found) return undefined;
    sweep(this.answered, (deadline) => deadline, this.now());
    if (this.answered.size >= MAX_ANSWERED) this.answered.delete(this.answered.keys().next().value!);
    this.answered.set(digestOf(sealed), this.now() + REQUEST_MS);
    return found;
  }
  issue(approval: Approval): string | undefined {
    sweep(this.codes, (entry) => entry.deadline, this.now());
    if (this.codes.size >= MAX_CODES) return undefined;
    const code = secret();
    this.codes.set(digestOf(code), { approval, deadline: this.now() + CODE_MS });
    return code;
  }
  /**
   * A code is good for one attempt, whether or not that attempt succeeds. `replayed` names the connection an earlier
   * use of the same code made.
   */
  redeem(
    code: string,
    connectionId: string,
  ): { approval: Approval } | { replayed: Approval; connectionId: string } | undefined {
    const found = this.codes.get(digestOf(code));
    if (!found || found.deadline <= this.now()) return undefined;
    if (found.used) return { replayed: found.approval, connectionId: found.used.connectionId };
    found.used = { connectionId };
    return { approval: found.approval };
  }
}
