import type { OutputBinding } from '../../domain/output-owner/index.js';
import { handoffAbsence, refreshOutputSnapshot } from './absence.js';
import { getRun } from '../../application/runs/index.js';
import { createEventDiscovery } from '../../adapters/outbound/runner/index.js';
import type { EventBinding } from '../../ports/events.js';
import type { OutputByteStore } from '../../ports/output-bytes.js';
import type { OutputRuntime, OutputRuntimeOptions, OutputRuntimeState } from '../../ports/output-runtime.js';
import { OutputTransferError } from '../../ports/output-transfer.js';
import type { OutputTransfers, OutputTransferOutcome } from '../../ports/output-transfer.js';
import { finalizeWithSourceHistory } from './source-history.js';
import { Backoff, logRefusal } from '../../application/backoff/index.js';
import { storeFailed } from '../../ports/store-failure.js';
import { OutputByteError } from '../../ports/output-bytes.js';
import { requireValue, transferValue } from './validation.js';

type Verdict = 'fatal' | 'retry' | 'attempt' | 'transport' | 'source_unavailable' | 'store_unavailable';
function judged(error: unknown, stopped: boolean): Verdict {
  if (error instanceof OutputTransferError) return judgedTransfer(error, stopped);
  // A native file failure that no agent can cause stays fatal, as the store failing does.
  if (error instanceof OutputByteError)
    return ['integrity', 'damaged', 'custody_missing'].includes(error.code)
      ? 'attempt'
      : error.code === 'busy'
        ? 'retry'
        : 'fatal';
  return storeFailed(error) ? 'fatal' : 'attempt';
}
function judgedTransfer({ code }: OutputTransferError, stopped: boolean): Verdict {
  if (code === 'busy' || (stopped && ['cancelled', 'closed'].includes(code))) return 'retry';
  if (code === 'storage' || code === 'cleanup' || code === 'closed') return 'fatal';
  if (code === 'transport' || code === 'source_unavailable' || code === 'store_unavailable') return code;
  return 'attempt';
}
/** Publications in hand at once; each agent has one of them at most (decision 078). */
const ACTIVE_LIMIT = 8;
/** Private composition seam: production always supplies the real transfer/files owners. */
export class OutputScheduler implements OutputRuntime {
  private readonly discover: ReturnType<typeof createEventDiscovery>;
  private readonly active = new Map<EventBinding, { abort: AbortController; original: Promise<void> }>();
  private readonly backoff = new Backoff();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private scanner: Promise<void> | undefined;
  private closing?: Promise<void>;
  private transferClose?: Promise<void>;
  private readonly children: { child: { close(): Promise<void> }; closing?: Promise<void> }[] = [];
  private notification?: Promise<void>;
  private stopped = false;
  private failed = false;
  private closed = false;
  private failure?: { error: unknown };
  private problem: OutputRuntimeState['problem'] = null;
  constructor(
    private readonly options: OutputRuntimeOptions,
    private readonly transfers: OutputTransfers<OutputBinding>,
    private readonly files: Pick<OutputByteStore, 'close'>,
  ) {
    this.discover = createEventDiscovery(options.outputs.scan);
  }
  own(child: { close(): Promise<void> }): void {
    if (this.children.length >= 4 || this.stopped) throw new Error('Output child ownership unavailable');
    this.children.push({ child });
  }
  failedChild(error: unknown): void {
    this.fail(error);
  }
  start(): void {
    this.turn();
  }
  state(): OutputRuntimeState {
    return Object.freeze({
      status: this.closed ? 'closed' : this.failed ? 'failed' : 'running',
      active: this.active.size,
      problem: this.problem,
    });
  }
  private fence(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const owner of this.active.values()) owner.abort.abort();
    for (const owner of this.children) {
      if (!owner.closing) {
        try {
          owner.closing = owner.child.close();
        } catch (error) {
          owner.closing = Promise.reject(error);
        }
      }
      void owner.closing.catch((error) => this.fail(error));
    }
    this.transferClose ??= this.transfers.close();
    void this.transferClose.catch((error) => this.fail(error));
  }
  private fail(error: unknown): void {
    if (this.failed) return;
    this.failed = true;
    this.failure = { error };
    this.problem = 'operation_failure';
    this.fence();
    this.notification = Promise.resolve()
      .then(() => this.options.onFailure(error))
      .catch((notification) => {
        this.problem = 'failure_notification';
        this.failure = { error: new AggregateError([error, notification], 'Output failure notification failed') };
      });
  }
  private turn(): void {
    if (this.stopped) return;
    this.timer = undefined;
    const scan = Promise.resolve()
      .then(() => this.scan())
      .catch((error) => this.fail(error))
      .finally(() => {
        this.scanner = undefined;
        if (!this.stopped) this.timer = setTimeout(() => this.turn(), this.options.intervalMs ?? 250);
      });
    this.scanner = scan;
  }
  private async scan(): Promise<void> {
    if (this.stopped || this.active.size >= ACTIVE_LIMIT) return;
    const busy = new Set([...this.active.keys()].map((value) => value.journalAuthority));
    const candidate = await this.discover(
      (binding) =>
        busy.has(binding.journalAuthority) ||
        this.backoff.waiting(binding.journalAuthority) ||
        this.backoff.waiting(binding.key.attempt.attemptId),
    );
    if (this.stopped || !candidate) return;
    const binding = candidate.binding;
    const abort = new AbortController();
    const original = Promise.resolve()
      .then(() => this.run(binding, abort.signal))
      .catch((error) => this.fail(error))
      .finally(() => this.active.delete(binding));
    this.active.set(binding, { abort, original });
  }
  /**
   * The store or the local files failing stops publication. Anything else came from the agent:
   * an unreachable one is backed off as a whole, a bad source holds back its own attempt.
   */
  private transferFailure(binding: EventBinding, error: unknown): void {
    const verdict = judged(error, this.stopped);
    if (verdict === 'fatal') return this.fail(error);
    if (verdict === 'retry') return;
    if (verdict !== 'attempt') this.problem = verdict;
    if (verdict === 'store_unavailable') return;
    const held = verdict === 'transport' ? binding.journalAuthority : binding.key.attempt.attemptId;
    logRefusal('outputs', { attemptId: binding.key.attempt.attemptId }, error, this.backoff.failed(held));
  }
  private async run(binding: EventBinding, signal: AbortSignal): Promise<void> {
    if (this.stopped) return;
    const job = this.transfers.transfer(binding, signal);
    let outcome: OutputTransferOutcome | undefined;
    let absent = false;
    const result = job.result
      .then((value) => {
        outcome = transferValue(value, binding);
      })
      .catch((error) => {
        if (error instanceof OutputTransferError && error.code === 'source_absent') absent = true;
        else this.transferFailure(binding, error);
      });
    const settled = job.settled.catch((error) => this.fail(error));
    await Promise.all([result, settled]);
    if (this.stopped) return;
    if (absent) {
      try {
        await handoffAbsence(this.options, binding, signal);
      } catch (error) {
        this.transferFailure(binding, error);
      }
      return;
    }
    if (outcome?.kind !== 'published') return;
    this.backoff.succeeded(binding.journalAuthority);
    try {
      await this.finalizeSource(binding, outcome, signal);
    } catch (error) {
      this.transferFailure(binding, error);
    }
  }
  private async finalizeSource(
    binding: EventBinding,
    outcome: Extract<OutputTransferOutcome, { kind: 'published' }>,
    signal: AbortSignal,
  ): Promise<void> {
    const attempt = binding.key.attempt;
    const run = await getRun(
      {
        id: binding.key.runId,
        scope: { kind: 'workspace', organizationId: attempt.organizationId, workspaceId: attempt.workspaceId },
      },
      this.options.runs,
    );
    requireValue(run.activeAttemptId === attempt.attemptId);
    if (this.stopped) return;
    const request = {
      binding,
      sourceDigest: outcome.sourceDigest,
      manifestDigest: outcome.manifestDigest,
      expectedRunVersion: run.version,
    };
    let value;
    try {
      value = await finalizeWithSourceHistory(this.options, request, run, signal);
    } catch (error) {
      const code = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
      if (code === 'conflict' || code === 'queue_full') return;
      throw error;
    }
    if (value === 'refresh' && !signal.aborted) await refreshOutputSnapshot(this.options, binding, signal);
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.fence();
    this.closing = this.drain();
    return this.closing;
  }
  private async drain(): Promise<void> {
    const originals = await Promise.allSettled([
      this.scanner,
      this.transferClose,
      ...this.children.map((owner) => owner.closing),
      ...[...this.active.values()].map((owner) => owner.original),
    ]);
    // Never release the lease before producer, scanner, Run and finalization originals retire.
    let nativeError: { error: unknown } | undefined;
    try {
      await this.files.close();
    } catch (error) {
      nativeError = { error };
      this.fail(error);
    }
    await this.notification;
    const rejected = originals.find((value) => value.status === 'rejected');
    if (this.failure) throw this.failure.error;
    if (nativeError) throw nativeError.error;
    if (rejected?.status === 'rejected') throw rejected.reason;
  }
}
