import { performance } from 'node:perf_hooks';
import { validatePrimitive } from '@beetle/contracts';
import type { AttemptSnapshot } from '@beetle/contracts';
import type { Scope } from '../admission/index.js';
import { cleanupAccess } from '../cleanup-access/index.js';
import { JournalError } from '../journal/index.js';
import type { Journal } from '../journal/index.js';
import { qualifyRetainedDaemon, removeRetained, retainedRuntime } from '../backends/docker/index.js';
import type { DockerTransport, Operation } from '../backends/docker/index.js';
import { reaperCandidates } from './candidates.js';
import type { Candidate } from './candidates.js';

export interface RuntimeReaperOptions {
  readonly journal: Pick<Journal, 'get' | 'admission' | 'retirements' | 'readOutputDelivery' | 'readOutputAbsence'>;
  readonly transport: DockerTransport;
  readonly installationId: string;
  readonly daemonId: () => string;
  /** No installation entry or supervisor actor owns this attempt in this process. */
  idle(key: Scope): boolean;
  readonly intervalMs?: number;
  readonly perTick?: number;
}
const BUDGET_MS = 30_000;

/**
 * Decision 039: removes the engine container and live mailbox of an attempt whose admission is
 * released and settled, so finished work does not keep stopped containers until its Run is
 * deleted. Never touches charged, running or foreign runtimes; output files stay for retirement.
 */
export class RuntimeReaper {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<unknown> | undefined;
  private readonly abort = new AbortController();
  private stopped = false;
  constructor(private readonly options: RuntimeReaperOptions) {}
  start(): void {
    if (this.stopped || this.timer) return;
    this.schedule();
  }
  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.active = this.tick().finally(() => {
        this.active = undefined;
        this.schedule();
      });
    }, this.options.intervalMs ?? 60_000);
    this.timer.unref?.();
  }
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.abort.abort();
  }
  async close(): Promise<void> {
    this.stop();
    await this.active;
  }
  /** One bounded pass; failures are reported and retried on the next pass. */
  async tick(): Promise<{ removed: number; refused: number }> {
    const counts = { removed: 0, refused: 0 };
    const operation: Operation = { deadline: performance.now() + BUDGET_MS, signal: this.abort.signal };
    try {
      const { transport, installationId } = this.options;
      await qualifyRetainedDaemon(transport, operation, this.options.daemonId());
      const candidates = await reaperCandidates(transport, operation, installationId);
      for (const candidate of candidates.slice(0, this.options.perTick ?? 16)) {
        if (this.stopped) break;
        const outcome = await this.reap(candidate, operation);
        if (outcome) counts[outcome]++;
      }
    } catch {
      counts.refused++;
    }
    if (counts.removed || counts.refused) report(counts);
    return counts;
  }
  private async reap(candidate: Candidate, operation: Operation): Promise<'removed' | 'refused' | undefined> {
    const { key } = candidate;
    if (!validKey(key) || !this.options.idle(key)) return undefined;
    const facts = await this.released(candidate);
    if (!facts) return undefined;
    let lease: { release(): void };
    try {
      lease = cleanupAccess(this.options.journal.retirements).acquire(key);
    } catch {
      return undefined;
    }
    try {
      if (!this.options.idle(key)) return undefined;
      await removeRetained(this.options.transport, operation, retainedRuntime(facts));
      return 'removed';
    } catch {
      return 'refused';
    } finally {
      lease.release();
    }
  }
  /** Journal facts, never Docker labels, authorize removal: released, settled, same intent. */
  private async released(candidate: Candidate) {
    try {
      return await this.releasedFacts(candidate);
    } catch (error) {
      if (error instanceof JournalError) return undefined;
      throw error;
    }
  }
  private async releasedFacts(candidate: Candidate) {
    const { key } = candidate;
    const { journal } = this.options;
    const snapshot = await journal.get(key);
    if (!settled(snapshot, candidate.intentDigest)) return undefined;
    // Delivery close may still read the stopped container's live mailbox; wait for closure.
    if (!((await journal.readOutputDelivery(key)) ?? (await journal.readOutputAbsence(key)))) return undefined;
    const value = await journal.admission({ kind: 'reservation', key });
    if (!('status' in value) || value.status !== 'released') return undefined;
    const { runtimeId, specDigest } = value;
    if (typeof runtimeId !== 'string' || typeof specDigest !== 'string') return undefined;
    const { installationId } = this.options;
    return { ...key, installationId, intentDigest: snapshot.intentDigest, runtimeId, specDigest };
  }
}
function settled(snapshot: AttemptSnapshot, intentDigest: string): boolean {
  const admission = snapshot.admission;
  return (
    admission?.state === 'released' && admission.disposition === 'settled' && snapshot.intentDigest === intentDigest
  );
}
function validKey(key: Scope): boolean {
  return (
    key.generation === 1 &&
    [key.organizationId, key.workspaceId, key.attemptId].every((id) => validatePrimitive('uuid', id).ok)
  );
}
function report(counts: { removed: number; refused: number }): void {
  try {
    process.stderr.write(`${JSON.stringify({ component: 'agent', event: 'runtime_reaper', ...counts })}\n`);
  } catch {
    /* Diagnostics never change cleanup. */
  }
}
