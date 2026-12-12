/** Fixed owner names; logs and tests use them, `/healthz` reports only `storage_stalled`. */
export type StallOwner = 'staging' | 'collection';
interface Issued {
  readonly owner: StallOwner;
  readonly since: number;
  readonly boundMs: number;
  reported: boolean;
}
/**
 * Issued native file operations outside the Journal (slow-storage decision 6). An operation
 * still unanswered after its owner's no-progress bound is a stall: `/healthz` reports it until
 * the operation returns. Nothing is cancelled, retried or exited here; the owner keeps the
 * original and its outcome, as before.
 */
export class StorageStalls {
  private readonly issued = new Set<Issued>();
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly write: (line: string) => void = (line) => process.stderr.write(line),
  ) {}
  /** Registers one issued operation; the returned release is idempotent. */
  begin(owner: StallOwner, boundMs: number): () => void {
    const entry: Issued = { owner, since: this.now(), boundMs: Math.max(0, boundMs), reported: false };
    this.issued.add(entry);
    this.timer ??= setInterval(() => this.stalled(), 5_000);
    this.timer.unref?.();
    return () => {
      if (!this.issued.delete(entry)) return;
      if (entry.reported) this.log({ event: 'storage_stall_cleared', owner, forMs: this.age(entry) });
    };
  }
  /** Times one issued operation until it settles, whatever its outcome. */
  async watch<T>(owner: StallOwner, boundMs: number, issue: () => Promise<T>): Promise<T> {
    const release = this.begin(owner, boundMs);
    try {
      return await issue();
    } finally {
      release();
    }
  }
  /** The first owner with an operation past its bound, else null; logs each stall once. */
  stalled(): StallOwner | null {
    if (this.issued.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    let owner: StallOwner | null = null;
    for (const entry of this.issued) {
      const age = this.age(entry);
      if (age < entry.boundMs) continue;
      owner ??= entry.owner;
      if (!entry.reported) {
        entry.reported = true;
        this.log({ event: 'storage_stalled', owner: entry.owner, forMs: age });
      }
    }
    return owner;
  }
  private age(entry: Issued): number {
    return Math.max(0, Math.round(this.now() - entry.since));
  }
  private log(fields: Record<string, unknown>): void {
    try {
      this.write(`${JSON.stringify({ component: 'agent', ...fields })}\n`);
    } catch {
      /* Diagnostics never change custody. */
    }
  }
}
/** One per process, like native custody; `/healthz` reads it. */
export const storageStalls = new StorageStalls();
