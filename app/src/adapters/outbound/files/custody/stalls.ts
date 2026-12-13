import type { NativePort } from './native.js';

/** Fixed owner names; logs and tests use them, `/healthz` reports only `storage_stalled`. */
export type StallOwner = 'output_files' | 'upload_staging';
interface Issued {
  readonly owner: StallOwner;
  readonly since: number;
  readonly boundMs: number;
  reported: boolean;
}
/**
 * Issued native file operations outside the metadata database (decision 042).
 * An operation still unanswered after its owner's no-progress bound is a stall: `/healthz`
 * reports it until the operation returns. Nothing is cancelled, retried or exited here;
 * the issuing job keeps the original and its outcome, as before.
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
      this.write(`${JSON.stringify({ component: 'backend', ...fields })}\n`);
    } catch {
      /* Diagnostics never change custody. */
    }
  }
}
/** One per process, like the output namespace owner; `/healthz` reads it. */
export const storageStalls = new StorageStalls();

/**
 * Times every native operation of one job. `progress` runs when an operation returns, before
 * the caller's own checks, so a job's deadline measures time without progress, not a total.
 */
export function watchedPort(
  port: NativePort,
  watch: { readonly owner: StallOwner; readonly boundMs: number; readonly progress?: () => void },
  stalls: StorageStalls = storageStalls,
): NativePort {
  async function issue<T>(operation: () => Promise<T>): Promise<T> {
    const release = stalls.begin(watch.owner, watch.boundMs);
    try {
      return await operation();
    } finally {
      release();
      watch.progress?.();
    }
  }
  return {
    open: (...args) => issue(() => port.open(...args)),
    lstat: (...args) => issue(() => port.lstat(...args)),
    fstat: (...args) => issue(() => port.fstat(...args)),
    realpath: (...args) => issue(() => port.realpath(...args)),
    mkdir: (...args) => issue(() => port.mkdir(...args)),
    link: (...args) => issue(() => port.link(...args)),
    unlink: (...args) => issue(() => port.unlink(...args)),
    statfs: (...args) => issue(() => port.statfs(...args)),
    close: (...args) => issue(() => port.close(...args)),
    sync: (...args) => issue(() => port.sync(...args)),
    truncate: (...args) => issue(() => port.truncate(...args)),
    read: (...args) => issue(() => port.read(...args)),
    write: (...args) => issue(() => port.write(...args)),
  };
}
