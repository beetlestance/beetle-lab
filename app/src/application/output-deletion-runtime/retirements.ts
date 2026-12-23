import { validate, encodeCanonicalJson } from '@beetle/contracts';
import { captureOutputRetirementRequest, captureOutputRetirementReply } from '@beetle/contracts/output-retirement';
import type { ClientResult } from '@beetle/contracts';
import type { RetirementRequest } from '@beetle/contracts/output-retirement';
import type { OutputDeletionSummary } from '../../ports/output-deletion-metadata.js';
import type { RetirementProgress } from './types.js';
import { capacityRefusal, retirementPage, sameDeletion } from './values.js';
import { check } from './step.js';
import { copyReleaseId } from '../../domain/copy-release/index.js';
import type { DeletionContext } from './step.js';
import type { Quarantine } from './quarantine.js';
import type { AgentCalls } from './agent-calls.js';
/** Advisory bounded discovery only; durable metadata remains recovery authority. */
export class Retirements {
  private cursor: string | undefined;
  private candidates: readonly OutputDeletionSummary[] = [];
  constructor(
    private readonly options: RetirementProgress,
    private readonly quarantine: Quarantine,
    private readonly agents: AgentCalls,
  ) {}
  async step(context: DeletionContext): Promise<void> {
    check(context);
    const candidate = await this.discover(context);
    if (!candidate) return;
    const key = { id: candidate.id, runId: candidate.runId, scope: candidate.scope };
    if (!(await this.reserve(candidate))) return;
    check(context);
    const request = await this.request(candidate);
    if (!request) return;
    check(context);
    const reply = await this.agents.ask({
      lane: 'retirement',
      agent: request.journalAuthority,
      item: candidate.id,
      call: () => this.options.gateway.retireOutput(request, context.signal),
      retryable: (result) => transportRetry(result, request),
      accept: (value) => captureOutputRetirementReply(value, request, this.options.digest),
    });
    check(context);
    if (!reply || reply.state === 'pending') return;
    // Keep the exact immutable reply alive until the metadata carrier actually settles.
    try {
      await this.options.metadata.recordCleanupAck({ key, reply });
    } catch (error) {
      if (!this.quarantine.admit('retirement', candidate, error))
        this.agents.refused('retirement', candidate.id, error);
    }
    check(context);
  }
  /** The deletion's retirement request; undefined once metadata set its attempt aside (decision 064). */
  private async request(candidate: OutputDeletionSummary): Promise<RetirementRequest | undefined> {
    const key = { id: candidate.id, runId: candidate.runId, scope: candidate.scope };
    let request: RetirementRequest;
    try {
      request = captureOutputRetirementRequest(await this.options.metadata.retirementRequest(key));
    } catch (error) {
      if (this.quarantine.admit('retirement', candidate, error)) return undefined;
      throw error;
    }
    bindRequest(request, candidate, this.options.digest);
    return request;
  }
  private async discover(context: DeletionContext): Promise<OutputDeletionSummary | undefined> {
    if (this.candidates.length === 0) {
      const page = retirementPage(
        await this.options.metadata.scanRetirements({ limit: 32, ...(this.cursor ? { cursor: this.cursor } : {}) }),
      );
      check(context);
      this.cursor = page.nextCursor ?? undefined;
      this.candidates = page.items;
    }
    // An item held back is passed over; a later pass offers it again.
    const next = this.candidates.findIndex((item) => !this.agents.waiting(item.id));
    const candidate = this.candidates[next];
    this.candidates = next === -1 ? [] : this.candidates.slice(next + 1);
    return candidate;
  }
  /** False for a capacity refusal or a deletion already set aside in this start (decision 064). */
  private async reserve(candidate: OutputDeletionSummary): Promise<boolean> {
    if (this.quarantine.has(candidate.id)) return false;
    const key = { id: candidate.id, runId: candidate.runId, scope: candidate.scope };
    try {
      sameDeletion(await this.options.metadata.reserveControl(key), candidate);
      return true;
    } catch (error) {
      if (capacityRefusal(error)) return false;
      throw error;
    }
  }
}
export function transportRetry(
  result: Extract<ClientResult<unknown>, { ok: false }>,
  request: RetirementRequest,
): boolean {
  const error = result.error;
  if (error.kind === 'transport' || error.kind === 'timeout') return true;
  if (error.kind !== 'protocol') return false;
  const captured = JSON.parse(encodeCanonicalJson(error.protocol, 16384)) as unknown;
  const checked = validate('ProtocolError', captured);
  if (!checked.ok) return false;
  const value = checked.value;
  return (
    value.organizationId === request.organizationId &&
    value.workspaceId === request.workspaceId &&
    value.attemptId === request.attemptId &&
    value.retry === 'transport'
  );
}

function bindRequest(
  request: RetirementRequest,
  candidate: OutputDeletionSummary,
  digest: (value: string) => string,
): void {
  if (
    (request.deletionId !== candidate.id && request.deletionId !== copyReleaseId(request.attemptId, digest)) ||
    request.runId !== candidate.runId ||
    request.organizationId !== candidate.scope.organizationId ||
    request.workspaceId !== candidate.scope.workspaceId
  )
    throw Error('Retirement request mismatch');
}
