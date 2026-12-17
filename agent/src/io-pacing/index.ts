/**
 * Decision 063, amended: staging and collection file operations share this many libuv threads.
 * The default pool has four; the output guard's two concurrent scans keep the other two, so a scan
 * waits behind at most two paced operations instead of every queued copy and read.
 */
export const PACED_IO_TASKS = 2;
export interface IoPacingStatus {
  readonly active: number;
  readonly queued: number;
}
/** The owner of one paced operation: its live check, and the signal it stops with. */
export interface PacedOwner {
  /** Throws the owner's own failure once it is cancelled, expired or closed. */
  readonly admit?: () => void;
  readonly signal?: AbortSignal;
}
type Release = () => void;
/**
 * A first-in, first-out limit on issued native file operations. A permit covers one operation and
 * returns when it settles or when its owner stops, whichever is first: an original the owner has
 * given up on (a stalled device, a deadline) is still retained by that owner but no longer holds
 * other owners back. Nothing inside an operation takes another permit, so the limit cannot
 * deadlock. `admit` runs when the permit is granted, before the operation is issued: an owner that
 * stopped while queued leaves the queue at once and issues nothing.
 */
export class IoPacer {
  private active = 0;
  private readonly queue: (() => void)[] = [];
  constructor(readonly limit: number = PACED_IO_TASKS) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64) throw new RangeError('io pacing limit');
  }
  run<T>(issue: () => Promise<T>, owner: PacedOwner = {}): Promise<T> {
    if (this.active < this.limit) {
      this.active++;
      return this.issue(issue, owner, this.permit());
    }
    return this.wait(owner).then((release) => this.issue(issue, owner, release));
  }
  status(): IoPacingStatus {
    return { active: this.active, queued: this.queue.length };
  }
  private wait(owner: PacedOwner): Promise<Release> {
    return new Promise<Release>((granted, refused) => {
      const signal = owner.signal;
      if (signal?.aborted) {
        refused(refusal(owner));
        return;
      }
      const leave = () => {
        const index = this.queue.indexOf(waiter);
        if (index >= 0) this.queue.splice(index, 1);
        refused(refusal(owner));
      };
      const waiter = () => {
        signal?.removeEventListener('abort', leave);
        granted(this.permit());
      };
      this.queue.push(waiter);
      signal?.addEventListener('abort', leave, { once: true });
    });
  }
  private issue<T>(issue: () => Promise<T>, owner: PacedOwner, release: Release): Promise<T> {
    const signal = owner.signal;
    let work: Promise<T>;
    try {
      if (signal?.aborted) throw refusal(owner);
      owner.admit?.();
      work = Promise.resolve(issue());
    } catch (error) {
      release();
      return Promise.reject(error as Error);
    }
    signal?.addEventListener('abort', release, { once: true });
    return work.finally(() => {
      signal?.removeEventListener('abort', release);
      release();
    });
  }
  /** One permit; returning it twice is a no-op. */
  private permit(): Release {
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    };
  }
}
function refusal(owner: PacedOwner): unknown {
  try {
    owner.admit?.();
  } catch (error) {
    return error;
  }
  return owner.signal?.reason ?? new Error('io pacing cancelled');
}
/** One per process, like the storage stall monitor: every stager and collector shares it. */
export const ioPacer = new IoPacer();
