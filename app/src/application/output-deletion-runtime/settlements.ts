import { captureSettlementRequest, captureSettlementReply } from '@beetle/contracts/output-settlement';
import { captureOutputRetirementRequest } from '@beetle/contracts/output-retirement';
import type { RetirementRequest } from '@beetle/contracts/output-retirement';
import type { OutputDeletionSummary } from '../../ports/output-deletion-metadata.js';
import type { SettlementProgress } from './types.js';
import { settlementPage, sameDeletion, capacityRefusal } from './values.js';
import { check } from './step.js';
import { copyReleaseId } from '../../domain/copy-release/index.js';
import type { DeletionContext } from './step.js';
import { transportRetry } from './retirements.js';
import { setAsideRefusal } from './quarantine.js';
import type { Quarantine } from './quarantine.js';
/** Serial reconciliation; uncertain agent delivery preserves all remaining backend debt. */
export class Settlements {
  private cursor: string | undefined;
  private candidates: readonly OutputDeletionSummary[] = [];
  private retryAt = 0;
  private delay = 1000;
  constructor(
    private readonly options: SettlementProgress,
    private readonly quarantine: Quarantine,
  ) {}
  async step(context: DeletionContext): Promise<void> {
    if (performance.now() < this.retryAt) return;
    check(context);
    const candidate = await this.discover(context);
    if (!candidate || this.quarantine.has(candidate.id)) return;
    const key = { id: candidate.id, runId: candidate.runId, scope: candidate.scope };
    try {
      sameDeletion(await this.options.metadata.reserveControl(key), candidate);
    } catch (error) {
      if (capacityRefusal(error)) return;
      throw error;
    }
    check(context);
    if (candidate.kind === 'unsent') {
      await this.settle(candidate, { key, agentReply: null });
      check(context);
      return;
    }
    const read = await this.retirement(candidate);
    if (!read) return;
    const { retirement, state } = read;
    check(context);
    const request = captureSettlementRequest({ version: 1, retirement, cleanupReplyDigest: state.ack.replyDigest });
    const result = await this.options.gateway.settleOutput(request, context.signal);
    check(context);
    if (!result.ok) {
      if (transportRetry(result, retirement)) {
        this.retryAt = performance.now() + this.delay;
        this.delay = Math.min(30000, this.delay * 2);
        return;
      }
      throw Error('Settlement gateway refused');
    }
    const agentReply = captureSettlementReply(result.value, request, this.options.digest);
    this.retryAt = 0;
    this.delay = 1000;
    await this.settle(candidate, { key, agentReply });
    check(context);
  }
  /** Request and ACK of a deletion; undefined once metadata set its attempt aside (decision 064). */
  private async retirement(candidate: OutputDeletionSummary) {
    const key = { id: candidate.id, runId: candidate.runId, scope: candidate.scope };
    let retirement: RetirementRequest;
    let state: Awaited<ReturnType<SettlementProgress['metadata']['cleanupAck']>>;
    try {
      retirement = captureOutputRetirementRequest(await this.options.metadata.retirementRequest(key));
      bindRequest(retirement, key, this.options.digest);
      state = await this.options.metadata.cleanupAck(key);
    } catch (error) {
      if (setAsideRefusal(error) && this.quarantine.admit('settlement', candidate, error)) return undefined;
      throw error;
    }
    if (state.kind !== 'stored') throw Error('Settlement ACK unavailable');
    return { retirement, state };
  }
  private async settle(candidate: OutputDeletionSummary, write: Parameters<SettlementProgress['store']['settle']>[0]) {
    try {
      await this.options.store.settle(write);
    } catch (error) {
      if (!this.quarantine.admit('settlement', candidate, error)) throw error;
    }
  }
  private async discover(context: DeletionContext) {
    if (!this.candidates.length) {
      const page = settlementPage(
        await this.options.metadata.scanSettlements({ limit: 32, ...(this.cursor ? { cursor: this.cursor } : {}) }),
      );
      check(context);
      this.cursor = page.nextCursor ?? undefined;
      this.candidates = page.items;
    }
    const next = this.candidates[0];
    this.candidates = this.candidates.slice(1);
    return next;
  }
}

function bindRequest(
  retirement: ReturnType<typeof captureOutputRetirementRequest>,
  key: { id: string; runId: string; scope: { organizationId: string; workspaceId: string } },
  digest: (value: string) => string,
): void {
  if (
    (retirement.deletionId !== key.id && retirement.deletionId !== copyReleaseId(retirement.attemptId, digest)) ||
    retirement.runId !== key.runId ||
    retirement.organizationId !== key.scope.organizationId ||
    retirement.workspaceId !== key.scope.workspaceId
  )
    throw Error('Settlement original mismatch');
}
