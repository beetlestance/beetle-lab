import { Settlements } from './settlements.js';
import { OutputByteError } from '../../ports/output-bytes.js';
import type { OutputFileJob } from '../../ports/output-bytes.js';
import type { OutputDeletionSummary } from '../../ports/output-deletion-metadata.js';
import type { OutputDeletionRuntime, OutputDeletionRuntimeOptions } from './types.js';
import { deletionPage, capacityRefusal, sameDeletion } from './values.js';
import { Retirements } from './retirements.js';
import { Reclaims } from './reclaims.js';
import { CopyReleases } from './copy-releases.js';
import { AgentCalls } from './agent-calls.js';
import { deletionStep, deletionContext, check, stalledTurn, storeUnavailable, FileBackoff } from './step.js';
import type { DeletionContext } from './step.js';
import { Quarantine, fileRefusal } from './quarantine.js';
export type { OutputDeletionRuntime, OutputDeletionRuntimeOptions, DeletionProgress } from './types.js';
/** Time a turn may go without progress before it gives way to the next turn. */
const DELETION_STALL_MS = 30000;
class Deletions implements OutputDeletionRuntime {
  private readonly abort = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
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
  private readonly copyReleases: CopyReleases | undefined;
  private readonly quarantine = new Quarantine();
  private readonly backoff = new FileBackoff();
  private readonly agents = new AgentCalls();
  private unsubscribe: (() => void) | undefined;
  constructor(private readonly options: OutputDeletionRuntimeOptions) {
    this.settlements = options.settlement
      ? new Settlements(options.settlement, this.quarantine, this.agents)
      : undefined;
    this.reclaims = options.reclaim ? new Reclaims(options.reclaim) : undefined;
    this.retirements = options.retirement
      ? new Retirements(options.retirement, this.quarantine, this.agents)
      : undefined;
    this.copyReleases = options.copyRelease ? new CopyReleases(options.copyRelease, this.agents) : undefined;
  }
  start(): void {
    this.unsubscribe = this.options.setAsideClearances?.subscribe((cleared) => {
      // Decision 064: the marker is gone, so the lanes may offer the attempt again in this start.
      this.copyReleases?.forget(cleared.attemptId);
      this.quarantine.releaseSetAside(cleared.runId);
    });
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
        if (stalledTurn(error)) return this.restartFiles();
        if (storeUnavailable(error)) return this.storeUnavailable();
        this.fail(error);
      })
      .finally(() => {
        this.original = undefined;
        if (!this.abort.signal.aborted) this.timer = setTimeout(() => this.turn(), this.options.intervalMs ?? 250);
      });
  }
  private async step(): Promise<void> {
    if (this.abort.signal.aborted) return;
    const context = deletionContext(
      this.abort.signal,
      this.options.freeSpaceReserveBytes,
      this.options.stallMs ?? DELETION_STALL_MS,
    );
    this.turnNumber = (this.turnNumber + 1) % (this.copyReleases ? 5 : this.reclaims ? 4 : this.settlements ? 3 : 2);
    await this.lane()(context);
  }
  /**
   * A stalled turn is not a failure (decision 042): storage health reports a stalled
   * native operation, and the file lane restarts from durable metadata, as a new start would.
   */
  private restartFiles(): void {
    this.current = undefined;
    this.cursor = undefined;
  }
  /** The file stays pending in metadata; file turns back off and then resume from metadata. */
  private storeUnavailable(): void {
    this.restartFiles();
    this.backoff.failed();
  }
  /** One lane per turn; an absent or idle lane gives its turn to file removal. */
  private lane(): (context: DeletionContext) => Promise<void> {
    const lane = this.serialLane();
    if (lane) return (c) => lane.step(c);
    if (this.backoff.waiting()) return async () => undefined;
    return (c) => this.fileStep(c);
  }
  /** Turns 1-4: retirement, settlement, then reclamation and copy release unless idle. */
  private serialLane(): { step(context: DeletionContext): Promise<void> } | undefined {
    const idleable = this.turnNumber === 4 ? this.copyReleases : this.turnNumber === 3 ? this.reclaims : undefined;
    if (idleable) return idleable.idle() ? undefined : idleable;
    if (this.turnNumber === 2) return this.settlements;
    return this.turnNumber === 1 ? this.retirements : undefined;
  }
  private async fileStep(context: DeletionContext): Promise<void> {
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
  private async fileProgress(context: DeletionContext): Promise<void> {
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
      this.backoff.reset();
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
      !fileRefusal(value.error) &&
      !stalledTurn(value.error) &&
      !storeUnavailable(value.error)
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
    this.unsubscribe?.();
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
    ...captureCopyRelease(options),
    ...(options.setAsideClearances ? { setAsideClearances: options.setAsideClearances } : {}),
  });
  runtime.start();
  return runtime;
}
function requireOptions(options: OutputDeletionRuntimeOptions): void {
  requireBounds(options);
  if (options.settlement && !options.retirement) throw Error('Settlement requires retirement');
  if (options.reclaim && !options.settlement) throw Error('Reclamation requires settlement');
  if (options.copyRelease && !options.retirement) throw Error('Copy release requires retirement');
  if (Boolean(options.fileOnly) === Boolean(options.retirement)) throw Error('Explicit deletion mode required');
}
function requireBounds(options: OutputDeletionRuntimeOptions): void {
  if (!within(options.intervalMs ?? 250, 60000)) throw Error('Invalid deletion interval');
  if (!within(options.stallMs ?? DELETION_STALL_MS, 300_000)) throw Error('Invalid deletion stall bound');
  if (!Number.isSafeInteger(options.freeSpaceReserveBytes) || options.freeSpaceReserveBytes < 0)
    throw Error('Invalid deletion reserve');
}
function within(value: number, maximum: number): boolean {
  return Number.isSafeInteger(value) && value >= 25 && value <= maximum;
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

function captureCopyRelease(options: OutputDeletionRuntimeOptions): Pick<OutputDeletionRuntimeOptions, 'copyRelease'> {
  const c = options.copyRelease;
  if (!c) return {};
  const m = c.metadata;
  return {
    copyRelease: Object.freeze({
      digest: c.digest,
      gateway: Object.freeze({ retireOutput: c.gateway.retireOutput.bind(c.gateway) }),
      metadata: Object.freeze({
        scanCopyReleases: m.scanCopyReleases.bind(m),
        copyReleaseRequest: m.copyReleaseRequest.bind(m),
        recordCopyRelease: m.recordCopyRelease.bind(m),
      }),
    }),
  };
}
