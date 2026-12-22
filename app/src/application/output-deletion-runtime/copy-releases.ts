import { encodeCanonicalJson } from '@beetle/contracts';
import type { ClientResult } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import { captureOutputRetirementRequest, captureOutputRetirementReply } from '@beetle/contracts/output-retirement';
import type { RetirementRequest } from '@beetle/contracts/output-retirement';
import type { OutputCopyReleaseKey, OutputCopyReleasePage } from '../../ports/output-deletion-metadata.js';
import { copyReleaseId } from '../../domain/copy-release/index.js';
import type { CopyReleaseProgress } from './types.js';
import { transportRetry } from './retirements.js';
import { check } from './step.js';
import type { DeletionContext } from './step.js';
export const COPY_RELEASE_LIMIT = 32;
/** A full pass that found nothing to release waits this long before walking again. */
export const COPY_RELEASE_IDLE_MS = 30000;
const SET_ASIDE_LIMIT = 1024;
/**
 * Item refusals: the Run changed, began deletion or is not funded, and the next start retries it;
 * or metadata set its attempt aside (decision 064), and the release scan no longer offers it.
 * `internal` is a statement the metadata store could not run: it fails this release, never the backend.
 */
const ITEM_CODES = new Set(['conflict', 'not_found', 'capacity_unavailable', 'attempt_set_aside', 'internal']);

/**
 * Decision 057: acknowledges finalised performance attempts to the agent with the ordinary
 * retirement request under the attempt's release ID; the agent then deletes its copy. The row
 * is recorded pending before the request leaves, so a deletion that begins meanwhile reuses it.
 */
export class CopyReleases {
  private after: string | undefined;
  private candidates: readonly OutputCopyReleaseKey[] = [];
  private readonly setAside = new Set<string>();
  private foundInPass = 0;
  private idleUntil = 0;
  private retryAt = 0;
  private delay = 1000;
  constructor(private readonly options: CopyReleaseProgress) {}
  /**
   * Decision 064: the owner cleared this attempt's marker; it is no longer skipped in this start,
   * and an idle pass ends so the next scan offers it.
   */
  forget(attemptId: string): void {
    if (this.setAside.delete(attemptId.toLowerCase())) this.idleUntil = 0;
  }
  /** False while idle or backing off, so the runtime gives the turn to file removal. */
  idle(): boolean {
    const now = performance.now();
    return now < this.idleUntil || now < this.retryAt;
  }
  async step(context: DeletionContext): Promise<void> {
    check(context);
    const key = await this.discover(context);
    if (!key || this.setAside.has(key.attemptId)) return;
    const request = await this.request(key);
    check(context);
    if (!request) return;
    const result = await this.options.gateway.retireOutput(request, context.signal);
    check(context);
    if (!result.ok) {
      if (transportRetry(result, request)) return this.backOff(key, retryOutcome(result.error));
      return this.refuse(key, 'agent_refused');
    }
    const reply = captureOutputRetirementReply(result.value, request, this.options.digest);
    if (reply.state === 'pending') return this.backOff(key, 'pending');
    this.retryAt = 0;
    this.delay = 1000;
    try {
      await this.options.metadata.recordCopyRelease({ key, reply });
    } catch (error) {
      this.refuse(key, itemCode(error) ?? rethrow(error));
    }
    check(context);
  }
  private async request(key: OutputCopyReleaseKey): Promise<RetirementRequest | undefined> {
    try {
      const request = captureOutputRetirementRequest(await this.options.metadata.copyReleaseRequest(key));
      bindRequest(request, key, this.options.digest);
      return request;
    } catch (error) {
      this.refuse(key, itemCode(error) ?? rethrow(error));
      return undefined;
    }
  }
  /**
   * Pending or unreachable: keep the item first and wait, 1 s doubling to 30 s. Each wait is
   * reported, so a release the agent never completes is visible rather than silently retried.
   */
  private backOff(key: OutputCopyReleaseKey, outcome: string): void {
    this.candidates = [key, ...this.candidates];
    this.retryAt = performance.now() + this.delay;
    const line = { component: 'backend', event: 'copy_release_retry', attemptId: key.attemptId, outcome };
    process.stderr.write(`${JSON.stringify({ ...line, retryMs: this.delay })}\n`);
    this.delay = Math.min(this.delay * 2, 30000);
  }
  private refuse(key: OutputCopyReleaseKey, code: string): void {
    if (this.setAside.size >= SET_ASIDE_LIMIT) throw Error('Too many refused copy releases');
    this.setAside.add(key.attemptId);
    const line = { component: 'backend', event: 'copy_release_set_aside', attemptId: key.attemptId, code };
    process.stderr.write(`${JSON.stringify(line)}\n`);
  }
  private async discover(context: DeletionContext): Promise<OutputCopyReleaseKey | undefined> {
    if (this.candidates.length === 0) {
      const query = { limit: COPY_RELEASE_LIMIT, ...(this.after ? { after: this.after } : {}) };
      const page = copyReleasePage(await this.options.metadata.scanCopyReleases(query), query.after);
      check(context);
      this.candidates = page.items;
      this.foundInPass += page.items.filter((item) => !this.setAside.has(item.attemptId)).length;
      this.after = page.after ?? undefined;
      if (page.after === null) {
        if (this.foundInPass === 0) this.idleUntil = performance.now() + COPY_RELEASE_IDLE_MS;
        this.foundInPass = 0;
      }
    }
    const next = this.candidates[0];
    this.candidates = this.candidates.slice(1);
    return next;
  }
}
/** The retryable failure as a fixed word: the transport kind or the agent's protocol reason. */
function retryOutcome(error: Extract<ClientResult<unknown>, { ok: false }>['error']): string {
  return error.kind === 'protocol' ? (error.protocol?.reason ?? 'protocol') : error.kind;
}
function itemCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = Object.getOwnPropertyDescriptor(error, 'code')?.value as unknown;
  return typeof code === 'string' && ITEM_CODES.has(code) ? code : undefined;
}
function rethrow(error: unknown): never {
  throw error;
}
function bindRequest(request: RetirementRequest, key: OutputCopyReleaseKey, digest: (value: string) => string): void {
  if (
    request.deletionId !== copyReleaseId(key.attemptId, digest) ||
    request.attemptId !== key.attemptId ||
    request.runId !== key.runId ||
    request.organizationId !== key.scope.organizationId ||
    request.workspaceId !== key.scope.workspaceId
  )
    throw Error('Copy release request mismatch');
}
function copyReleasePage(input: OutputCopyReleasePage, after: string | undefined): OutputCopyReleasePage {
  const page = JSON.parse(encodeCanonicalJson(input, 65536)) as OutputCopyReleasePage;
  const valid =
    Array.isArray(page.items) &&
    page.items.length <= COPY_RELEASE_LIMIT &&
    (page.after === null || page.after === page.items.at(-1)?.attemptId) &&
    page.items.every(
      (item) =>
        validateApi('WorkspaceScope', item.scope).ok &&
        validateApi('Uuid', item.runId).ok &&
        validateApi('Uuid', item.attemptId).ok &&
        (after === undefined || item.attemptId > after),
    );
  if (!valid) throw Error('Invalid copy release page');
  return page;
}
