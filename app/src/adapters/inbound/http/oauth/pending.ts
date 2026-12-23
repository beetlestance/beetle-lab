import type { Actor } from '../../../../ports/access.js';
import type { TokenPermission } from '../../../../domain/access/index.js';
import { digestOf, secret } from './secrets.js';

const REQUEST_MS = 10 * 60_000;
const CODE_MS = 60_000;
const MAX_REQUESTS = 1024;
const MAX_CODES = 1024;

/** A validated authorization request, waiting for the person's answer. */
export interface Request {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly state: string | undefined;
  readonly challenge: string;
}
/** What an approval gave, waiting to be exchanged once. */
export interface Approval {
  readonly request: Request;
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
function sweep<T extends { deadline: number }>(table: Map<string, T>, now: number): void {
  for (const [key, entry] of table) if (entry.deadline <= now) table.delete(key);
}

/** Waiting sign-ins and codes live in memory: bounded, short-lived and gone at a restart. */
export class Authorizations {
  private readonly requests = new Map<string, { request: Request; deadline: number }>();
  private readonly codes = new Map<string, Code>();
  constructor(private readonly now: () => number) {}
  /** The id of a new waiting request, or undefined when the table is full of unexpired ones. */
  open(request: Request): string | undefined {
    sweep(this.requests, this.now());
    if (this.requests.size >= MAX_REQUESTS) return undefined;
    const id = secret();
    this.requests.set(id, { request, deadline: this.now() + REQUEST_MS });
    return id;
  }
  read(id: string): Request | undefined {
    const found = this.requests.get(id);
    return found && found.deadline > this.now() ? found.request : undefined;
  }
  /** Takes the request: it is answered once. */
  take(id: string): Request | undefined {
    const found = this.read(id);
    this.requests.delete(id);
    return found;
  }
  issue(approval: Approval): string | undefined {
    sweep(this.codes, this.now());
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

/** Fixed one-minute windows, per client address and for everyone, for the calls that need no credential. */
export class CallLimit {
  private start = 0;
  private total = 0;
  private readonly counts = new Map<string, number>();
  constructor(
    private readonly now: () => number,
    private readonly perClient: number,
    private readonly overall: number,
  ) {}
  admit(client: string): boolean {
    if (this.now() - this.start >= 60_000) {
      this.start = this.now();
      this.total = 0;
      this.counts.clear();
    }
    const count = (this.counts.get(client) ?? 0) + 1;
    if (count > this.perClient || this.total >= this.overall) return false;
    this.counts.set(client, count);
    this.total += 1;
    return true;
  }
}
