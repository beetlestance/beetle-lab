/**
 * The one queue between a service and its trace or log exporter (decision 054). It never blocks a
 * caller: `push` is synchronous and constant time, a full queue drops the record and counts it,
 * and at most one batch is being sent at a time. A batch that fails or outlasts its deadline is
 * dropped and counted, never retried here.
 */
import type { BatchLimits } from './signals.js';

export interface BatchReport {
  /** A record arrived at a full queue and was dropped. */
  dropped(): void;
  /** A batch failed or timed out and was dropped. */
  failed(): void;
}
export interface BatchCounts {
  readonly queued: number;
  readonly dropped: number;
  readonly failed: number;
  readonly sent: number;
}
/** Sends one batch; resolves true when the collector accepted it. May reject. */
export type SendBatch<T> = (items: readonly T[]) => Promise<boolean>;

function quietly(report: () => void): void {
  try {
    report();
  } catch {
    /* A diagnostic never reaches the caller. */
  }
}

export class BoundedBatch<T> {
  private queue: T[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sending: Promise<void> | undefined;
  private closed = false;
  private counts = { dropped: 0, failed: 0, sent: 0 };

  constructor(
    private readonly limits: BatchLimits,
    private readonly send: SendBatch<T>,
    private readonly report: BatchReport,
  ) {}

  push(item: T): void {
    if (this.closed) return;
    if (this.queue.length >= this.limits.maxQueueSize) {
      this.counts.dropped += 1;
      quietly(() => this.report.dropped());
      return;
    }
    this.queue.push(item);
    if (this.queue.length >= this.limits.maxExportBatchSize) this.schedule(0);
    else this.schedule(this.limits.scheduledDelayMs);
  }
  status(): BatchCounts {
    return { queued: this.queue.length, ...this.counts };
  }
  /** Sends everything queued now, one batch at a time; never rejects. */
  async flush(): Promise<void> {
    this.cancelTimer();
    await this.sending;
    while (this.queue.length > 0) await this.sendNext();
  }
  /** Refuses new records, then flushes; never rejects. */
  async close(): Promise<void> {
    this.closed = true;
    await this.flush();
  }

  private schedule(delayMs: number): void {
    if (this.sending) return;
    if (this.timer && delayMs > 0) return;
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.sendNext().then(() => {
        if (this.queue.length > 0) this.schedule(this.nextDelay());
      });
    }, delayMs);
    this.timer.unref?.();
  }
  private nextDelay(): number {
    return this.queue.length >= this.limits.maxExportBatchSize ? 0 : this.limits.scheduledDelayMs;
  }
  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
  private sendNext(): Promise<void> {
    if (this.sending) return this.sending;
    const items = this.queue.splice(0, this.limits.maxExportBatchSize);
    if (items.length === 0) return Promise.resolve();
    this.sending = this.attempt(items).finally(() => {
      this.sending = undefined;
    });
    return this.sending;
  }
  private async attempt(items: readonly T[]): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), this.limits.exportTimeoutMs);
      timer.unref?.();
    });
    let accepted: boolean;
    try {
      accepted = await Promise.race([this.send(items), deadline]);
    } catch {
      accepted = false;
    } finally {
      clearTimeout(timer);
    }
    if (accepted) this.counts.sent += items.length;
    else {
      this.counts.failed += 1;
      quietly(() => this.report.failed());
    }
  }
}
