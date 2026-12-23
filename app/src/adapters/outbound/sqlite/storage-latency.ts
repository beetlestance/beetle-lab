import { performance } from 'node:perf_hooks';

/**
 * Decision 085: a running database worker with work waiting and nothing finished for this long has
 * failed. Long enough to ride out a disk that stops for tens of seconds.
 */
export const STORAGE_STALL_MS = 30_000;
/** One operation slower than this logs `storage_slow` (rate-limited). */
export const STORAGE_SLOW_MS = 1000;
const WINDOW_MS = 300_000;
const CAPACITY = 1024;
const LOG_INTERVAL_MS = 60_000;

export interface StorageLatencySnapshot {
  /** Operations completed in the rolling window (five minutes, newest 1024). */
  readonly samples: number;
  readonly p50Ms: number | null;
  readonly p99Ms: number | null;
  readonly maxMs: number | null;
  /** Operation kind of the slowest sample; a fixed code identifier, never a payload. */
  readonly slowestOperation: string | null;
}

function percentile(sorted: readonly number[], fraction: number): number | null {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]! : null;
}

/**
 * Rolling service time of a serial storage worker, measured on the main thread with the
 * clock the progress watchdog uses: an operation's time runs from its dispatch, or from the
 * previous completion if the worker was still busy, to its reply. Diagnostics only; it never
 * changes a failure decision, and a faulty log sink cannot interrupt the caller.
 */
export class StorageLatency {
  private readonly ms: number[] = [];
  private readonly at: number[] = [];
  private readonly kinds: string[] = [];
  private next = 0;
  private lastCompleted: number | undefined;
  private lastLogged = -Infinity;

  constructor(
    private readonly component: 'journal' | 'metadata',
    readonly now: () => number = () => performance.now(),
  ) {}

  completed(operation: string, sentAt: number): void {
    const now = this.now();
    const ms = Math.max(0, Math.round(now - Math.max(sentAt, this.lastCompleted ?? sentAt)));
    this.lastCompleted = now;
    this.ms[this.next] = ms;
    this.at[this.next] = now;
    this.kinds[this.next] = operation;
    this.next = (this.next + 1) % CAPACITY;
    if (ms > STORAGE_SLOW_MS && now - this.lastLogged >= LOG_INTERVAL_MS) {
      this.lastLogged = now;
      write({ component: this.component, event: 'storage_slow', operation, ms, p99Ms: this.snapshot().p99Ms });
    }
  }

  snapshot(): StorageLatencySnapshot {
    const since = this.now() - WINDOW_MS;
    let slowest = -1;
    const values: number[] = [];
    for (let index = 0; index < this.ms.length; index++) {
      if (this.at[index]! < since) continue;
      values.push(this.ms[index]!);
      if (slowest < 0 || this.ms[index]! > this.ms[slowest]!) slowest = index;
    }
    values.sort((a, b) => a - b);
    return {
      samples: values.length,
      p50Ms: percentile(values, 0.5),
      p99Ms: percentile(values, 0.99),
      maxMs: values.at(-1) ?? null,
      slowestOperation: slowest < 0 ? null : this.kinds[slowest]!,
    };
  }

  /** Fields `worker_failed` adds: how long since any operation finished, and the recent p99. */
  failure(): { lastCompletedAgoMs: number | null; p99Ms: number | null } {
    return {
      lastCompletedAgoMs: this.lastCompleted === undefined ? null : Math.round(this.now() - this.lastCompleted),
      p99Ms: this.snapshot().p99Ms,
    };
  }
}

/** Fixed operational fields only; never commands, SQL, paths or causes. */
function write(entry: Record<string, unknown>): void {
  try {
    process.stderr.write(`${JSON.stringify(entry)}\n`);
  } catch {
    /* Diagnostics must not interrupt storage work. */
  }
}
