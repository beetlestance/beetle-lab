import { captureStoredStoppedObservation } from '@beetle/contracts/output-source';
import { CHART_JOB_REASONS, CHART_JOB_WAITING } from '../../../../ports/chart-jobs.js';
import type { ChartJobResult, ChartJobReason, ChartJobStore, ClaimedChartJob } from '../../../../ports/chart-jobs.js';
import type { EventBinding } from '../../../../ports/events.js';
import type { StoppedObservation } from '@beetle/contracts/output-source';
import { captureEventBinding } from '../../../../domain/events/index.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import type { SqlConnection } from '../connection.js';
import { boundedCopy, sha256 } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { transaction } from '../transaction.js';

const iso = (ms: number) => new Date(ms).toISOString();
export type ChartJobOperation =
  | { kind: 'claimChartJob'; nowMs: number }
  | { kind: 'finishChartJob'; attemptId: string; nowMs: number; result: ChartJobResult }
  | { kind: 'recoverChartJobs'; nowMs: number };
const kinds = ['claimChartJob', 'finishChartJob', 'recoverChartJobs'];
export function chartJobOperation(input: unknown): input is ChartJobOperation {
  if (!input || typeof input !== 'object') return false;
  const descriptor = Object.getOwnPropertyDescriptor(input, 'kind');
  return !!descriptor && 'value' in descriptor && kinds.includes(descriptor.value as string);
}
/** A finished history is at most 2 MiB; the rest of a request is a few identifiers. */
export const CHART_JOB_REQUEST_BYTES = 2_097_152 + 4096;
export const CHART_JOB_REPLY_BYTES = 65536;

const hasKeys = (value: object, keys: readonly string[]) =>
  Object.keys(value)
    .filter((key) => key !== 'messageId')
    .sort()
    .join(',') === [...keys].sort().join(',');
const natural = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
/** Closed shapes only; the worker transport may add a positive safe-integer messageId. */
export function captureChartJobOperation(input: unknown): ChartJobOperation {
  const copy = boundedCopy(input, CHART_JOB_REQUEST_BYTES) as ChartJobOperation;
  requireRule(chartJobOperation(copy) && natural(copy.nowMs));
  if (copy.kind !== 'finishChartJob') requireRule(hasKeys(copy, ['kind', 'nowMs']));
  else {
    requireRule(hasKeys(copy, ['kind', 'nowMs', 'attemptId', 'result']));
    requireRule(typeof copy.attemptId === 'string' && /^[0-9a-f-]{36}$/.test(copy.attemptId));
    const { result } = copy;
    if (result.ok) requireRule(hasKeys(result, ['ok', 'json', 'digest']) && /^[a-f0-9]{64}$/.test(result.digest));
    else requireRule(hasKeys(result, ['ok', 'reason']) && CHART_JOB_REASONS.includes(result.reason));
  }
  return copy;
}

/**
 * Called inside the finalisation transaction (both paths). The agent's hold becomes a queued job,
 * or at once a failed one: `missing` when the stop left nothing usable, `queue_full` past the bound.
 */
export function enqueueChartJob(
  db: SqlConnection,
  input: { binding: EventBinding; path: 'source' | 'absence'; observation: StoppedObservation; nowMs: number },
): void {
  const { binding, path, observation, nowMs } = input;
  const hold = JSON.parse(observation.json) as { status: 'held' | 'missing'; expiresAtMs: number };
  const waiting = db.prepare("SELECT count(*) n FROM execution_stopped_chart_jobs WHERE state='queued'").get()?.n;
  if (typeof waiting !== 'number') throw new StorageError('unavailable');
  const reason: ChartJobReason | null =
    hold.status === 'missing' ? 'missing' : waiting >= CHART_JOB_WAITING ? 'queue_full' : null;
  const { attempt } = binding.key;
  db.prepare(
    `INSERT INTO execution_stopped_chart_jobs(attempt_id,run_id,organization_id,workspace_id,intent_digest,
     journal_authority,path,state,reason,hold_json,hold_expires_ms,queued_at,finished_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    attempt.attemptId,
    binding.key.runId,
    attempt.organizationId,
    attempt.workspaceId,
    attempt.intentDigest,
    binding.journalAuthority,
    path,
    reason ? 'failed' : 'queued',
    reason,
    reason ? null : observation.json,
    reason ? null : hold.expiresAtMs,
    iso(nowMs),
    reason ? iso(nowMs) : null,
  );
}

type Row = Record<string, string | number | null | bigint | Uint8Array>;
function claimed(row: Row): ClaimedChartJob {
  return {
    binding: captureEventBinding({
      key: {
        runId: row.run_id,
        attempt: {
          attemptId: row.attempt_id,
          organizationId: row.organization_id,
          workspaceId: row.workspace_id,
          intentDigest: row.intent_digest,
          generation: 1,
        },
      },
      journalAuthority: row.journal_authority,
    }),
    path: row.path as 'source' | 'absence',
    hold: row.hold_json as string,
  };
}

export class ChartJobs {
  constructor(private readonly db: SqlConnection) {}
  execute(input: ChartJobOperation): ClaimedChartJob | number | null {
    const operation = captureChartJobOperation(input);
    return transaction(this.db, () => {
      if (operation.kind === 'claimChartJob') return this.claim(operation.nowMs);
      if (operation.kind === 'recoverChartJobs') return this.recover(operation.nowMs);
      return this.finish(operation.attemptId, operation.nowMs, operation.result);
    });
  }
  private claim(nowMs: number): ClaimedChartJob | null {
    this.db
      .prepare(
        `UPDATE execution_stopped_chart_jobs SET state='failed',reason='missing',hold_json=NULL,finished_at=?
         WHERE state='queued' AND hold_expires_ms<=?`,
      )
      .run(iso(nowMs), nowMs);
    if (this.db.prepare("SELECT 1 FROM execution_stopped_chart_jobs WHERE state='running'").get()) return null;
    const row = this.db
      .prepare(`SELECT * FROM execution_stopped_chart_jobs WHERE state='queued' ORDER BY queued_at,attempt_id LIMIT 1`)
      .get();
    if (!row) return null;
    this.db
      .prepare("UPDATE execution_stopped_chart_jobs SET state='running',started_at=? WHERE attempt_id=?")
      .run(iso(nowMs), String(row.attempt_id));
    return claimed(row);
  }
  private finish(attemptId: string, nowMs: number, result: ChartJobResult): null {
    const row = this.db
      .prepare("SELECT * FROM execution_stopped_chart_jobs WHERE attempt_id=? AND state='running'")
      .get(attemptId);
    if (!row) return null;
    const stored = result.ok ? this.history(row, result) : null;
    const reason = result.ok ? (stored ? null : 'malformed') : result.reason;
    this.db
      .prepare(
        `UPDATE execution_stopped_chart_jobs SET state=?,reason=?,hold_json=NULL,finished_at=?,
         history_json=?,history_digest=? WHERE attempt_id=?`,
      )
      .run(reason ? 'failed' : 'done', reason, iso(nowMs), stored?.json ?? null, stored?.digest ?? null, attemptId);
    return null;
  }
  /** The worker's history is trusted no further than its own check: canonical, this attempt's, digest-matched. */
  private history(row: Row, result: { json: string; digest: string }): StoppedObservation | null {
    const { binding } = claimed(row);
    try {
      const bytes = new TextEncoder().encode(result.json).length;
      return captureStoredStoppedObservation(
        { ...result, bytes },
        { ...binding.key.attempt, journalAuthority: binding.journalAuthority },
        sha256,
      );
    } catch {
      return null;
    }
  }
  private recover(nowMs: number): number {
    return Number(
      this.db
        .prepare(
          "UPDATE execution_stopped_chart_jobs SET state='failed',reason='interrupted',hold_json=NULL,finished_at=? WHERE state='running'",
        )
        .run(iso(nowMs)).changes,
    );
  }
}

/** The backend-side view of the three job operations; `call` is the metadata worker transport. */
export function chartJobClient(call: (operation: ChartJobOperation) => Promise<unknown>): ChartJobStore {
  return {
    claim: (nowMs) => call({ kind: 'claimChartJob', nowMs }) as Promise<ClaimedChartJob | null>,
    finish: async (attemptId, nowMs, result) => {
      await call({ kind: 'finishChartJob', attemptId, nowMs, result });
    },
    recover: (nowMs) => call({ kind: 'recoverChartJobs', nowMs }) as Promise<number>,
  };
}
