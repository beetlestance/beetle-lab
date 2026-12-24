import { LIVE_METRIC_FRESH_MS } from '@beetle/contracts/api';
import type { LiveMetricSnapshot } from '@beetle/contracts/api';
import { AttemptHistory } from './history.js';
import type { HistoryReader } from './types.js';
import type { Offer } from '@beetle/contracts';
import { LiveMetricReader } from '../live-metrics/index.js';
import type { LiveMetricRead } from '../live-metrics/index.js';
import type { Operation } from '../backends/docker/index.js';
import type { SamplingAdmission } from '../telemetry/index.js';
import type { BackendPort, Clock, LaunchInput, LiveMetricApprovalFactory } from './types.js';

/** Advisory state only; approval failure never changes launch or test outcome. */
export class AttemptLiveMetrics {
  private readonly history: AttemptHistory;
  private reader: LiveMetricReader | undefined;
  /** The newest frame the reader verified while the engine ran: one frame, never a corpus. */
  private last: LiveMetricSnapshot | undefined;
  private attempted = false;
  private closed = false;
  private ended = false;
  private closing: Promise<void> | undefined;
  private ending: Promise<void> | undefined;
  constructor(
    private readonly options: {
      input: LaunchInput;
      backend: BackendPort;
      clock: Clock;
      admission: SamplingAdmission;
      approve?: LiveMetricApprovalFactory;
      history?: HistoryReader;
    },
  ) {
    this.history = new AttemptHistory({
      input: options.input,
      clock: options.clock,
      admission: options.admission,
      read: (operation) => this.reader?.read(operation) ?? Promise.resolve({ ok: false, reason: 'unavailable' }),
      ...(options.history ? { history: options.history } : {}),
    });
  }
  approve(offer: Offer): void {
    if (this.attempted || this.closed) return;
    this.attempted = true;
    if (!this.options.backend.readLive || !this.options.approve) return;
    try {
      const approval = this.options.approve(offer, this.options.input);
      if (approval)
        this.reader = new LiveMetricReader({
          approval,
          clock: this.options.clock,
          read: (operation) => this.options.backend.readLive!(this.options.input.plan, operation),
        });
    } catch {
      /* Trusted policy rejection disables this advisory channel. */
    }
  }
  get pending(): boolean {
    return (this.reader?.pending ?? false) || this.history.pending;
  }
  read(operation: Operation): Promise<LiveMetricRead> {
    if (this.closed || this.ended) return Promise.resolve({ ok: false, reason: 'closed' });
    if (!this.reader) return Promise.resolve({ ok: false, reason: 'unavailable' });
    // Joining the reader's pending original does no IO of its own, so it takes no admission.
    if (this.reader.pending) return this.reader.read(operation).then(this.settle);
    const release = this.options.admission.acquire();
    if (!release) return Promise.resolve({ ok: false, reason: 'busy' });
    return this.reader.read(operation).then(this.settle).finally(release);
  }
  private readonly settle = (result: LiveMetricRead): LiveMetricRead => this.cooling(this.remember(result));
  private readonly remember = (result: LiveMetricRead): LiveMetricRead => {
    if (result.ok && (!this.last || result.frame.publishedSequence >= this.last.publishedSequence))
      this.last = result.frame;
    return result;
  };
  /**
   * Once the engine has said the load ended, it publishes nothing more while it wraps up: a fresh frame
   * is marked so, and when none is left the last verified one is repeated, marked and held. Like the
   * final frame, each answer is current for one freshness budget.
   */
  private cooling(result: LiveMetricRead): LiveMetricRead {
    if (!this.reader?.loadEnded || (!result.ok && result.reason === 'closed')) return result;
    if (result.ok) return { ...result, frame: { ...result.frame, loadEnded: true } };
    if (!this.last) return result;
    return {
      ok: true,
      frame: { ...this.last, loadEnded: true },
      freshUntilMonotonicMs: this.options.clock.monotonic() + LIVE_METRIC_FRESH_MS,
      held: true,
    };
  }
  /**
   * After the engine exits and before its output is collected (decision 048): the last
   * verified frame, marked final. No mailbox IO, so it takes no admission. Each answer is
   * current for one freshness budget from now: the engine cannot publish anything newer.
   * Without a verified frame (no read while it ran, or an agent restart) it stays unavailable.
   */
  readFinal(): LiveMetricRead {
    if (this.closed) return { ok: false, reason: 'closed' };
    if (!this.last) return { ok: false, reason: 'unavailable' };
    return {
      ok: true,
      frame: { ...this.last, final: true },
      freshUntilMonotonicMs: this.options.clock.monotonic() + LIVE_METRIC_FRESH_MS,
    };
  }
  readHistory(operation: Operation) {
    if (this.closed || this.ended) return Promise.resolve({ ok: false as const, reason: 'closed' as const });
    return this.history.read(operation);
  }
  /**
   * The engine exited on its own: stop mailbox and history IO now, but keep the verified
   * final frame readable until close (cancellation, retirement or shutdown).
   */
  end(): Promise<void> {
    if (!this.ending) {
      this.ended = true;
      this.ending = Promise.allSettled([this.reader?.close(), this.history.close()]).then((outcomes) => {
        if (outcomes.some((value) => value.status === 'rejected')) throw new Error('Advisory cleanup unavailable');
      });
      void this.ending.catch(() => undefined);
    }
    return this.ending;
  }
  close(): Promise<void> {
    if (!this.closing) {
      this.closed = true;
      this.closing = this.end();
    }
    return this.closing;
  }
}
