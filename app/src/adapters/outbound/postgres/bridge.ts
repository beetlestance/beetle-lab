import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { HEARTBEAT, SIGNAL, STARTUP_SEQ } from './bridge-protocol.js';
import type { HelperFailure, HelperReply, HelperRequest, PostgresConnectionSettings } from './bridge-protocol.js';

/**
 * The caller side of decision 044's bridge: a synchronous facade over the helper thread, for the
 * metadata worker, whose modules are synchronous. Each request posts one message and blocks in
 * `Atomics.wait` until the helper's answer, a deadline, or a stopped heartbeat. Any bridge failure
 * breaks the bridge for good and terminates the helper: the worker then fails `unavailable`, and
 * nothing is retried behind its back.
 */
export type BridgeFailure = HelperFailure | { readonly reason: 'timeout' | 'helper_exit' | 'broken' };

export class BridgeError extends Error {
  constructor(readonly failure: BridgeFailure) {
    super(`Postgres bridge ${failure.reason}${failure.reason === 'sql' ? ` ${failure.sqlstate}` : ''}`);
    this.name = 'BridgeError';
  }
}

export interface BridgeOptions {
  /** The bundled `postgres-helper.js` (a trusted `file:` URL from the composition root). */
  readonly helperUrl: URL;
  readonly settings: PostgresConnectionSettings;
  /** Helper heap: 32 MiB (decision 044's condition 3). */
  readonly heapMb?: number;
  /** A helper whose heartbeat stops this long is dead or wedged. */
  readonly deadAfterMs?: number;
}

/** Wait in slices this long, so a stopped heartbeat is noticed without waiting for the deadline. */
const SLICE_MS = 50;
/** On top of the server's own timeout, for the reply to travel back. */
const MARGIN_MS = 500;

export interface BridgeResult {
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number;
}

export class SyncBridge {
  private readonly signal = new SharedArrayBuffer(8);
  private readonly flag = new Int32Array(this.signal);
  private readonly port: MessagePort;
  private readonly worker: Worker;
  private readonly deadAfterMs: number;
  private seq = STARTUP_SEQ;
  private broken = false;
  private exited: Promise<number> | undefined;

  constructor(private readonly options: BridgeOptions) {
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.deadAfterMs = options.deadAfterMs ?? 2000;
    const heapMb = options.heapMb ?? 32;
    this.worker = new Worker(options.helperUrl, {
      workerData: { port: port2, signal: this.signal, settings: options.settings, heapMb },
      transferList: [port2],
      // A plain bundle: no inherited loader flags, whose hooks would wait on this blocked thread.
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: heapMb, maxYoungGenerationSizeMb: 4 },
    });
    // These run only when the worker's own loop turns; the heartbeat covers a blocked wait.
    this.worker.on('error', () => this.break());
    this.worker.on('exit', () => {
      this.broken = true;
    });
    this.take(STARTUP_SEQ, options.settings.connectTimeoutMs + MARGIN_MS);
  }

  get open(): boolean {
    return !this.broken;
  }

  query(text: string, values: readonly unknown[], idle: boolean): BridgeResult {
    return this.request({ kind: 'query', seq: this.seq + 1, text, values, idle });
  }

  exec(text: string, idle: boolean): void {
    this.request({ kind: 'exec', seq: this.seq + 1, text, idle });
  }

  /** Ends the session (releasing the lock with it) and the helper; safe after a failure. */
  close(): Promise<number> {
    if (!this.broken) {
      try {
        this.request({ kind: 'close', seq: this.seq + 1 });
      } catch {
        /* The helper is terminated below either way. */
      }
    }
    this.broken = true;
    return this.terminate();
  }

  private request(request: HelperRequest): BridgeResult {
    if (this.broken) throw new BridgeError({ reason: 'broken' });
    this.seq = request.seq;
    Atomics.store(this.flag, SIGNAL, 0);
    try {
      this.port.postMessage(request);
    } catch {
      this.break();
      throw new BridgeError({ reason: 'broken' });
    }
    return this.take(request.seq, this.options.settings.statementTimeoutMs + MARGIN_MS);
  }

  private take(seq: number, timeoutMs: number): BridgeResult {
    this.wait(timeoutMs);
    Atomics.store(this.flag, SIGNAL, 0);
    const reply = receiveMessageOnPort(this.port)?.message as HelperReply | undefined;
    if (!reply || reply.seq !== seq) this.fail({ reason: 'protocol' });
    if (!reply.ok) {
      // A server error leaves the session usable; anything else ends the bridge.
      if (reply.failure.reason !== 'sql') this.break();
      throw new BridgeError(reply.failure);
    }
    return { rows: reply.rows, rowCount: reply.rowCount };
  }

  /**
   * Blocks until the helper signals; throws on the deadline or a stopped heartbeat. Only `SIGNAL`
   * set to 1 ends the wait: a wake-up alone does not, because the helper sets `SIGNAL` before it
   * notifies, so the notify for the previous reply can land while this request is still unanswered.
   */
  private wait(timeoutMs: number): void {
    const start = performance.now();
    let beat = Atomics.load(this.flag, HEARTBEAT);
    // Silence is counted in this thread's own slices, not by the clock: after the whole process was
    // frozen, the helper has had no more chance to beat than one slice.
    let silentSlices = 0;
    for (;;) {
      Atomics.wait(this.flag, SIGNAL, 0, SLICE_MS);
      if (Atomics.load(this.flag, SIGNAL) === 1) return;
      const current = Atomics.load(this.flag, HEARTBEAT);
      if (current !== beat) [beat, silentSlices] = [current, 0];
      else if (++silentSlices * SLICE_MS > this.deadAfterMs) this.fail({ reason: 'helper_exit' });
      if (performance.now() - start > timeoutMs) this.fail({ reason: 'timeout' });
    }
  }

  private fail(failure: BridgeFailure): never {
    this.break();
    throw new BridgeError(failure);
  }

  private break(): void {
    this.broken = true;
    void this.terminate().catch(() => undefined);
  }

  private terminate(): Promise<number> {
    this.exited ??= this.worker.terminate();
    this.port.close();
    return this.exited;
  }
}
