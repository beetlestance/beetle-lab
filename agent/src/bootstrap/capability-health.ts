import type { OutputGuard } from '../guard/index.js';
import type { ObservationPublisher } from '../observation/index.js';
import type { TimeoutGuard } from '../timeout/index.js';

/** Why the agent cannot offer capacity, in the order the capability frame depends on them. */
export type CapabilityGap =
  | 'publisher_failed'
  | 'timeout_guard_clock'
  | 'timeout_guard_not_ready'
  | 'output_guard_not_ready'
  | 'observation_unavailable';

export interface CapabilityHealthOptions {
  readonly publisher: Pick<ObservationPublisher, 'status'>;
  /** The output and timeout guards every capability frame requires. */
  readonly guards: readonly [Pick<OutputGuard, 'status'>, Pick<TimeoutGuard, 'status'>];
  /** Unavailable this long before it is logged; startup normally settles well within it. */
  readonly logAfterMs?: number;
  /** Unavailable this long before `/healthz` reports it, so Docker marks the agent unhealthy. */
  readonly unhealthyAfterMs?: number;
  readonly intervalMs?: number;
  readonly now?: () => number;
  readonly write?: (line: string) => void;
}

export function capabilityGap(options: Pick<CapabilityHealthOptions, 'publisher' | 'guards'>): CapabilityGap | null {
  const publisher = options.publisher.status();
  if (publisher.failed) return 'publisher_failed';
  const [output, timeout] = [options.guards[0].status(), options.guards[1].status()];
  if (!timeout.ready) return timeout.reason === 'clock_integrity' ? 'timeout_guard_clock' : 'timeout_guard_not_ready';
  if (!output.ready) return 'output_guard_not_ready';
  return publisher.ready ? null : 'observation_unavailable';
}

/**
 * Watches whether the agent can offer capacity, independently of who asks. A gap that
 * lasts is logged once (and its recovery), and after `unhealthyAfterMs` the health
 * endpoint reports it; before this the agent stayed "healthy" with no line in its log
 * while every capability request was refused.
 */
export class CapabilityHealth {
  private since: number | null = null;
  private gap: CapabilityGap | null = null;
  private logged = false;
  private rollbacks = 0;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  private readonly write: (line: string) => void;
  constructor(private readonly options: CapabilityHealthOptions) {
    this.now = options.now ?? (() => performance.now());
    this.write = options.write ?? ((line) => process.stderr.write(line));
    // Watches from construction; a gap before the guards start is within the log delay.
    this.timer = setInterval(() => this.check(), options.intervalMs ?? 5_000);
    this.timer.unref?.();
  }
  close(): void {
    clearInterval(this.timer);
  }
  /** Null while available or only briefly unavailable; otherwise the lasting gap. */
  unhealthy(): CapabilityGap | null {
    this.check();
    const limit = this.options.unhealthyAfterMs ?? 120_000;
    return this.since !== null && this.now() - this.since >= limit ? this.gap : null;
  }
  check(): void {
    let gap: CapabilityGap | null;
    try {
      gap = capabilityGap(this.options);
      this.clockRollbacks();
    } catch {
      return;
    }
    const now = this.now();
    if (gap === null) {
      if (this.logged) this.log({ event: 'capabilities_restored' });
      this.since = null;
      this.gap = null;
      this.logged = false;
      return;
    }
    this.since ??= now;
    const changed = this.logged && gap !== this.gap;
    this.gap = gap;
    if ((!this.logged && now - this.since >= (this.options.logAfterMs ?? 30_000)) || changed) {
      this.logged = true;
      this.log({ event: 'capabilities_unavailable', reason: gap, forMs: Math.round(now - this.since) });
    }
  }
  private clockRollbacks(): void {
    const count = this.options.guards[1].status().clockRollbacks;
    if (count > this.rollbacks) this.log({ event: 'clock_rollback', count });
    this.rollbacks = count;
  }
  private log(fields: Record<string, unknown>): void {
    try {
      this.write(`${JSON.stringify({ component: 'agent', ...fields })}\n`);
    } catch {
      /* Diagnostics must never affect admission. */
    }
  }
}
