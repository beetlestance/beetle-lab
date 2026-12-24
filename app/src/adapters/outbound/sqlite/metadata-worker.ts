import { reportWorkerFailure, notifyWorkerFailure } from './failure-diagnostic.js';
import type { MetadataOptions } from './options.js';
import { currentActing, inRequest } from './access/acting.js';
import { captureReply } from './reply-capture.js';
import { Worker } from 'node:worker_threads';
import type { ChartJobStore } from '../../../ports/chart-jobs.js';
import { chartJobClient } from './chart-jobs/index.js';
import { liveHistoryClient } from './live-history/index.js';
import type { LiveHistoryStore } from '../../../ports/live-history.js';
import { checkedOperation, largeLane } from './input.js';
import { PlaceQueue } from './place-wait.js';
import { captureWorkerReply } from './worker-reply.js';
import type { WorkerReply } from './worker-reply.js';
import { RunRefused, StartupTimeout, StorageError } from './protocol.js';
import { STORAGE_STALL_MS, StorageLatency } from './storage-latency.js';
import type { StorageLatencySnapshot } from './storage-latency.js';
import type { Bootstrap, ErrorCode, Operation, Value } from './protocol.js';

interface Pending {
  /** As sent: the reply is captured against it. */
  operation: Operation;
  resolve(value: Value): void;
  reject(error: StorageError): void;
  lane: ReturnType<typeof largeLane>;
  sentAt: number;
}
function actingField(): { acting?: ReturnType<typeof currentActing> } {
  const acting = currentActing();
  return acting ? { acting } : {};
}
/** Owns the native metadata worker, bounded mailbox and physical termination. */
export abstract class MetadataWorker {
  private readonly worker: Worker;

  private readonly pending = new Map<number, Pending>();

  private readonly limit: number;

  private readonly runtimeTtlMs: number;

  private progressTimer: NodeJS.Timeout | undefined;

  private startupTimer: NodeJS.Timeout | undefined;

  private nextId = 0;

  private closing = false;

  protected failed = false;

  private readonly onFailure: ((error: StorageError) => void) | undefined;

  storageStatus(): 'ready' | 'closing' | 'unavailable' {
    return this.failed ? 'unavailable' : this.closing ? 'closing' : 'ready';
  }

  private readonly latency = new StorageLatency('metadata');

  private readonly places: PlaceQueue;

  /** Rolling operation latency; diagnostics only (storage-latency.ts). */
  storageLatency(): StorageLatencySnapshot {
    return this.latency.snapshot();
  }

  private closePromise: Promise<void> | undefined;

  private terminationPromise: Promise<number> | undefined;

  private readyResolve: () => void = () => undefined;

  private readyReject: (error: StorageError) => void = () => undefined;

  protected readonly ready: Promise<void>;

  protected constructor(options: MetadataOptions, bootstrap: Bootstrap) {
    this.onFailure = options.onFailure?.bind(options);
    this.limit = options.queueLimit ?? 32;
    this.places = new PlaceQueue({
      limit: this.limit,
      inFlight: () => this.pending.size,
      largeRefused: (lane) => this.largeRefused(lane),
      ended: () => this.closing || this.failed,
    });
    this.runtimeTtlMs = bootstrap.runtimeTtlMs ?? 5000;
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.worker = new Worker(options.workerUrl, {
      workerData: {
        path: options.path,
        bootstrap,
        ...(options.readOnly ? { readOnly: true, historicalIdentity: options.historicalIdentity } : {}),
        ...(options.postgres ? { postgres: options.postgres } : {}),
      },
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    this.worker.on('message', (reply: unknown) => this.receive(reply));
    this.worker.on('error', () => this.fail('unavailable', 'worker_error'));
    this.worker.on('exit', () => {
      if (!this.closing || this.pending.size) this.fail('unavailable', 'worker_exit');
    });
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.places.next();
    this.closePromise = this.send({ kind: 'close' })
      .then(() => undefined)
      .finally(() => this.terminate());
    return this.closePromise;
  }

  /** Pending writes may have committed; replay original intent after reopening. */
  async abort(): Promise<void> {
    this.closing = true;
    this.fail('unavailable', 'abort');
    await this.terminate();
  }

  readonly chartJobs: ChartJobStore = chartJobClient((operation) => this.call(operation));
  /** Decision 076: the interim history of a run that is still going. */
  readonly liveHistory: LiveHistoryStore = liveHistoryClient((operation) => this.call(operation));

  protected call(operation: Operation): Promise<Value> {
    const request = inRequest();
    if (!this.places.waits(operation.kind, largeLane(operation), request)) return this.admit(operation);
    // Checked before it may wait, so that a waiter holds a bounded request.
    let checked: Operation;
    try {
      checked = checkedOperation(operation, this.runtimeTtlMs);
    } catch {
      return Promise.reject(new StorageError('invalid_input'));
    }
    return this.places.run(largeLane(checked), request, () => this.admit(checked));
  }

  private admit(operation: Operation): Promise<Value> {
    if (this.closing) return Promise.reject(new StorageError('closed'));
    if (this.failed) return Promise.reject(new StorageError('unavailable'));
    if (this.pending.size >= this.limit) return Promise.reject(new StorageError('queue_full'));
    if (this.largeRefused(largeLane(operation))) return Promise.reject(new StorageError('queue_full'));
    try {
      return this.send(checkedOperation(operation, this.runtimeTtlMs));
    } catch {
      return Promise.reject(new StorageError('invalid_input'));
    }
  }

  /** Two large originals in flight at most; background producers hold one of them at most. */
  private largeRefused(lane: Pending['lane']): boolean {
    if (!lane) return false;
    const held = [...this.pending.values()].filter((value) => value.lane);
    return held.length >= 2 || (lane === 'background' && held.some((value) => value.lane === 'background'));
  }

  private send(operation: Operation): Promise<Value> {
    if (this.failed) return Promise.reject(new StorageError('unavailable'));
    if (!Number.isSafeInteger(this.nextId) || this.nextId < 0 || this.nextId >= Number.MAX_SAFE_INTEGER) {
      this.fail('unavailable');
      return Promise.reject(new StorageError('unavailable'));
    }
    const messageId = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(messageId, {
        resolve,
        reject,
        operation,
        lane: largeLane(operation),
        sentAt: this.latency.now(),
      });
      this.watchProgress(false);
      try {
        this.worker.postMessage({ ...operation, messageId, ...actingField() });
      } catch {
        this.fail('unavailable', 'post_failed');
      }
    });
  }

  private receive(input: unknown): void {
    if (this.failed) return;
    let reply: WorkerReply;
    try {
      reply = captureWorkerReply(input);
    } catch {
      this.fail('unavailable');
      return;
    }
    if (reply.kind !== 'result') {
      this.startup(reply);
      return;
    }
    const pending = this.pending.get(reply.messageId);
    if (!pending) {
      this.fail('unavailable');
      return;
    }
    if (reply.ok) this.resolve(reply, pending);
    else {
      if (reply.code === 'unavailable') {
        this.fail('unavailable');
        return;
      }
      this.release(reply.messageId);
      pending.reject(
        reply.problems
          ? new RunRefused(reply.problems)
          : new StorageError(reply.code, reply.fields, undefined, reply.largest, reply.room),
      );
    }
  }

  private resolve(reply: Extract<WorkerReply, { kind: 'result'; ok: true }>, pending: Pending): void {
    let value: Value;
    try {
      value = captureReply(pending.operation, reply.value);
    } catch {
      this.fail('unavailable');
      return;
    }
    this.release(reply.messageId);
    pending.resolve(value);
  }

  private release(messageId: number): void {
    const pending = this.pending.get(messageId);
    if (pending) this.latency.completed(pending.operation.kind, pending.sentAt);
    this.pending.delete(messageId);
    this.watchProgress();
    this.places.next();
  }

  private startup(reply: Exclude<WorkerReply, { kind: 'result' }>): void {
    if (reply.kind === 'startup_error') this.fail(reply.code);
    else if (reply.kind === 'ready') {
      clearTimeout(this.startupTimer);
      this.startupTimer = undefined;
      this.readyResolve();
    } else if (this.startupTimer) this.watchStartup();
    // Progress belongs to startup only; after ready it is a protocol violation.
    else this.fail('unavailable');
  }

  /**
   * Startup fails after 5 s without progress, not after 5 s in total (decision 041). The
   * worker reports progress after the open and after each committed migration step.
   */
  protected watchStartup(): void {
    clearTimeout(this.startupTimer);
    this.startupTimer = setTimeout(() => this.fail('unavailable', 'startup_timeout'), 5000);
  }

  /** Serial worker: every completion resets the bounded no-progress deadline. */
  private watchProgress(reset = true): void {
    if (!reset && this.progressTimer) return;
    clearTimeout(this.progressTimer);
    this.progressTimer = this.pending.size
      ? setTimeout(() => this.fail('unavailable', 'progress_timeout'), STORAGE_STALL_MS)
      : undefined;
  }

  protected fail(code: ErrorCode, reason = 'storage_failure'): void {
    if (this.failed) return;
    clearTimeout(this.progressTimer);
    clearTimeout(this.startupTimer);
    this.failed = true;
    reportWorkerFailure({
      reason,
      code,
      pending: this.pending.size,
      operation: this.pending.values().next().value?.operation.kind ?? null,
      ...this.latency.failure(),
    });
    this.readyReject(
      new StorageError(code, [], reason === 'startup_timeout' ? { cause: new StartupTimeout() } : undefined),
    );
    for (const pending of this.pending.values()) {
      pending.reject(new StorageError(code));
    }
    this.places.next();
    void this.terminate().catch(() => {});
    if (reason !== 'abort') notifyWorkerFailure(this.onFailure, new StorageError(code));
  }

  protected terminate(): Promise<number> {
    this.terminationPromise ??= this.worker.terminate().then((code) => {
      this.pending.clear();
      return code;
    });
    return this.terminationPromise;
  }
}
