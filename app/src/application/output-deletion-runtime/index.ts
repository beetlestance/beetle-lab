import { Settlements } from './settlements.js';
import { OutputByteError } from '../../ports/output-bytes.js';
import type { OutputFileJob } from '../../ports/output-bytes.js';
import type { OutputDeletionSummary } from '../../ports/output-deletion-metadata.js';
import type { OutputDeletionRuntime, OutputDeletionRuntimeOptions } from './types.js';
import { deletionPage, capacityRefusal, sameDeletion } from './values.js';
import { Retirements } from './retirements.js';
import { Reclaims } from './reclaims.js';
import { deletionStep, check } from './step.js';
import { Quarantine, fileRefusal } from './quarantine.js';
export type { OutputDeletionRuntime, OutputDeletionRuntimeOptions, DeletionProgress } from './types.js';
class Deletions implements OutputDeletionRuntime {
  private readonly abort = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  private original: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private notification: Promise<void> | undefined;
  private failure: { error: unknown } | undefined;
  private cursor: string | undefined;
  private current: { summary: OutputDeletionSummary; ordinal: number } | undefined;
  private native: OutputFileJob<unknown> | undefined;
  private readonly retirements: Retirements | undefined;
  private turnNumber = 0;
  private readonly settlements: Settlements | undefined;
  private readonly reclaims: Reclaims | undefined;
  private readonly quarantine = new Quarantine();
  constructor(private readonly options: OutputDeletionRuntimeOptions) {
    this.settlements = options.settlement ? new Settlements(options.settlement, this.quarantine) : undefined;
    this.reclaims = options.reclaim ? new Reclaims(options.reclaim) : undefined;
    this.retirements = options.retirement ? new Retirements(options.retirement) : undefined;
  }
  start(): void {
    this.turn();
  }
  private turn(): void {
    if (this.abort.signal.aborted) return;
    this.timer = undefined;
    this.original = Promise.resolve()
      .then(() => this.step())
      .catch((error) => {
        if (error instanceof OutputByteError && error.code === 'busy') return;
        if (this.abort.signal.aborted && !this.failure) return;
        this.fail(error);
      })
      .finally(() => {
        clearTimeout(this.deadlineTimer);
        this.deadlineTimer = undefined;
        this.original = undefined;
        if (!this.abort.signal.aborted) this.timer = setTimeout(() => this.turn(), this.options.intervalMs ?? 250);
      });
  }
  private async step(): Promise<void> {
    if (this.abort.signal.aborted) return;
    const context = {
      signal: this.abort.signal,
      deadline: performance.now() + 30000,
      freeSpaceReserveBytes: this.options.freeSpaceReserveBytes,
    };
    this.deadlineTimer = setTimeout(
      () => this.fail(Error('Deletion deadline')),
      Math.max(0, context.deadline - performance.now()),
    );
    this.turnNumber = (this.turnNumber + 1) % (this.reclaims ? 4 : this.settlements ? 3 : 2);
    await this.lane()(context);
  }
  /** One lane per turn; an idle reclaim turn goes to file removal, so other lanes keep their share. */
  private lane(): (context: Parameters<typeof check>[0]) => Promise<void> {
    if (this.turnNumber === 3 && this.reclaims && !this.reclaims.idle()) return (c) => this.reclaims!.step(c);
    if (this.turnNumber === 2 && this.settlements) return (c) => this.settlements!.step(c);
    if (this.turnNumber === 1 && this.retirements) return (c) => this.retirements!.step(c);
    return (c) => this.fileStep(c);
  }
  private async fileStep(context: Parameters<typeof check>[0]): Promise<void> {
    if (!this.current) {
      const query = { limit: 1, ...(this.cursor ? { cursor: this.cursor } : {}) };
      const page = deletionPage(await this.options.metadata.scan(query));
      if (this.abort.signal.aborted) return;
      check(context);
      this.cursor = page.nextCursor ?? undefined;
      const candidate = page.items[0];
      if (!candidate || this.quarantine.has(candidate.id)) return;
      let reserved: OutputDeletionSummary;
      try {
        reserved = await this.options.metadata.reserveControl({
          scope: candidate.scope,
          id: candidate.id,
          runId: candidate.runId,
        });
      } catch (error) {
        if (capacityRefusal(error)) return;
        throw error;
      }
      check(context);
      sameDeletion(reserved, candidate);
      if (reserved.stage === 'files_absent') return;
      this.current = { summary: candidate, ordinal: 0 };
    }
    await this.fileProgress(context);
  }
  /** One ordinal of the current deletion; an item refusal sets that deletion aside. */
  private async fileProgress(context: Parameters<typeof check>[0]): Promise<void> {
    const { summary, ordinal } = this.current!;
    this.current!.ordinal++;
    if (this.current!.ordinal === summary.fileCount) this.current = undefined;
    try {
      await deletionStep(
        this.options,
        { scope: summary.scope, id: summary.id, runId: summary.runId, ordinal },
        context,
        (job) => this.own(job),
      );
    } catch (error) {
      if (!this.quarantine.admit('files', summary, error)) throw error;
      this.current = undefined;
    }
  }
  private async own<T>(job: OutputFileJob<T>): Promise<T> {
    this.native = job;
    const result = job.result.then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    const settled = job.settled.catch((error) => {
      this.fail(error);
      return new Promise<never>(() => {});
    });
    const value = await result;
    if (
      !value.ok &&
      !this.abort.signal.aborted &&
      !(value.error instanceof OutputByteError && value.error.code === 'busy') &&
      !fileRefusal(value.error)
    )
      this.fail(value.error);
    await settled;
    this.native = undefined;
    if (!value.ok) throw value.error;
    return value.value;
  }
  private fence(): void {
    this.abort.abort();
    clearTimeout(this.timer);
    this.timer = undefined;
    clearTimeout(this.deadlineTimer);
    this.deadlineTimer = undefined;
  }
  private fail(error: unknown): void {
    if (this.failure) return;
    this.failure = { error };
    this.fence();
    this.notification = Promise.resolve()
      .then(() => this.options.onFailure(error))
      .catch((cause) => {
        this.failure = { error: new AggregateError([error, cause], 'Deletion failure notification failed', { cause }) };
      });
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.fence();
    this.closing = this.drain();
    return this.closing;
  }
  private async drain(): Promise<void> {
    await this.original;
    await this.notification;
    if (this.native) throw Error('Unsettled deletion original');
    if (this.failure) throw this.failure.error;
  }
}
/** Shares installed owners; reconciles existing deletion intents and exact settlement. */
export function startOutputDeletionRuntime(options: OutputDeletionRuntimeOptions): OutputDeletionRuntime {
  requireOptions(options);
  const m = options.metadata;
  const f = options.files;
  const metadata = Object.freeze({
    reserveControl: m.reserveControl.bind(m),
    scan: m.scan.bind(m),
    getFile: m.getFile.bind(m),
    recordPlan: m.recordPlan.bind(m),
    recordAbsence: m.recordAbsence.bind(m),
  });
  const files = Object.freeze({ prepareRemoval: f.prepareRemoval.bind(f), remove: f.remove.bind(f) });
  const runtime = new Deletions({
    ...options,
    metadata,
    files,
    ...captureRetirement(options),
    ...captureSettlement(options),
    ...captureReclaim(options),
  });
  runtime.start();
  return runtime;
}
function requireOptions(options: OutputDeletionRuntimeOptions): void {
  requireBounds(options);
  if (options.settlement && !options.retirement) throw Error('Settlement requires retirement');
  if (options.reclaim && !options.settlement) throw Error('Reclamation requires settlement');
  if (Boolean(options.fileOnly) === Boolean(options.retirement)) throw Error('Explicit deletion mode required');
}
function requireBounds(options: OutputDeletionRuntimeOptions): void {
  const interval = options.intervalMs ?? 250;
  if (!Number.isSafeInteger(interval) || interval < 25 || interval > 60000) throw Error('Invalid deletion interval');
  if (!Number.isSafeInteger(options.freeSpaceReserveBytes) || options.freeSpaceReserveBytes < 0)
    throw Error('Invalid deletion reserve');
}
function captureRetirement(options: OutputDeletionRuntimeOptions): Pick<OutputDeletionRuntimeOptions, 'retirement'> {
  const r = options.retirement;
  if (!r) return {};
  const rm = r.metadata;
  return {
    retirement: Object.freeze({
      digest: r.digest,
      gateway: Object.freeze({ retireOutput: r.gateway.retireOutput.bind(r.gateway) }),
      metadata: Object.freeze({
        scanRetirements: rm.scanRetirements.bind(rm),
        reserveControl: rm.reserveControl.bind(rm),
        retirementRequest: rm.retirementRequest.bind(rm),
        recordCleanupAck: rm.recordCleanupAck.bind(rm),
      }),
    }),
  };
}

function captureSettlement(options: OutputDeletionRuntimeOptions): Pick<OutputDeletionRuntimeOptions, 'settlement'> {
  const s = options.settlement;
  if (!s) return {};
  const m = s.metadata;
  return {
    settlement: Object.freeze({
      digest: s.digest,
      gateway: Object.freeze({ settleOutput: s.gateway.settleOutput.bind(s.gateway) }),
      store: Object.freeze({ settle: s.store.settle.bind(s.store), read: s.store.read.bind(s.store) }),
      metadata: Object.freeze({
        scanSettlements: m.scanSettlements.bind(m),
        reserveControl: m.reserveControl.bind(m),
        retirementRequest: m.retirementRequest.bind(m),
        cleanupAck: m.cleanupAck.bind(m),
      }),
    }),
  };
}

function captureReclaim(options: OutputDeletionRuntimeOptions): Pick<OutputDeletionRuntimeOptions, 'reclaim'> {
  const r = options.reclaim;
  if (!r) return {};
  const m = r.metadata;
  return {
    reclaim: Object.freeze({ clock: r.clock, metadata: Object.freeze({ reclaimRetired: m.reclaimRetired.bind(m) }) }),
  };
}
