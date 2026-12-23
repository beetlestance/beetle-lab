/**
 * The queued work a settings change can strand, and what each item may use at most. The cancelling
 * change and the status read behind Settings' count share this, so they cannot disagree.
 */
import type { Budget } from '@beetle/contracts/api';
import { withinPool } from '../../../domain/settings/index.js';
import type { SqlConnection } from './connection.js';
import { pendingFacts } from './dispatch-candidates.js';
import type { Settings } from './settings.js';
import { storedInteger, storedUuid } from './stored-values.js';

export interface QueuedRun {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly budget: Budget;
}
export interface QueuedExport {
  readonly id: string;
  readonly budget: Budget;
}
const keys = ['cpuMillis', 'memoryBytes', 'pids', 'timeoutMs', 'outputBytes'] as const;

export const fits = (budget: Budget, limit: Budget): boolean => keys.every((key) => budget[key] <= limit[key]);

/** A run's limit: the per-run ceilings, and for CPU and memory its organisation's cap (never above the pool). */
export function runLimits(settings: Settings): (organizationId: string) => Budget {
  const { perRunCeilings } = settings.capacity().installation.values;
  const limits = new Map<string, Budget>();
  return (organizationId) => {
    let limit = limits.get(organizationId);
    if (!limit) {
      limit = withinPool(perRunCeilings, settings.organizationCapacity(organizationId));
      limits.set(organizationId, limit);
    }
    return limit;
  };
}
/** Exports are bounded by the per-run ceilings and the installation's pool; organisation caps do not apply. */
export function exportLimit(settings: Settings): Budget {
  const { perRunCeilings, pool } = settings.capacity().installation.values;
  return withinPool(perRunCeilings, pool);
}

const sizeOf = (row: Record<string, unknown>): Budget => ({
  cpuMillis: storedInteger(row.cpu_millis),
  memoryBytes: storedInteger(row.memory_bytes),
  pids: storedInteger(row.pids),
  timeoutMs: storedInteger(row.timeout_ms),
  outputBytes: storedInteger(row.output_bytes),
});

/** Queued runs no agent has been sent that fit today's limits: the only runs a change may cancel. */
export function cancellableRuns(db: SqlConnection, settings: Settings): QueuedRun[] {
  const limit = runLimits(settings);
  return (
    pendingFacts(db)
      .filter((row) => row.state === 'queued' && row.current_attempt === 1)
      .filter((row) => row.possible_delivery === 0 && row.cancellation_requested === 0)
      // A run from before execution intents reserved nothing that could be compared.
      .filter((row) => row.queue_order !== null)
      .map((row) => ({
        organizationId: row.organization_id,
        workspaceId: row.workspace_id,
        runId: row.run_id,
        budget: sizeOf(row as unknown as Record<string, unknown>),
      }))
      .filter((run) => fits(run.budget, limit(run.organizationId)))
  );
}

const exportsSql = `SELECT id,cpu_millis,memory_bytes,pids,timeout_ms,output_bytes
 FROM export_jobs INDEXED BY exports_pending WHERE state IN ('queued','dispatching','generating','publishing','unknown')
 AND state='queued' AND cancellation_requested=0 AND possible_delivery=0`;

export function cancellableExports(db: SqlConnection, settings: Settings): QueuedExport[] {
  const limit = exportLimit(settings);
  return db
    .prepare(exportsSql)
    .all()
    .map((row) => ({ id: storedUuid(row.id), budget: sizeOf(row) }))
    .filter((job) => fits(job.budget, limit));
}

/** Cancellable work grouped by size: enough to count what a lower value would cancel. */
export function queuedReservations(db: SqlConnection, settings: Settings): { budget: Budget; count: number }[] {
  const groups = new Map<string, { budget: Budget; count: number }>();
  for (const { budget } of [...cancellableRuns(db, settings), ...cancellableExports(db, settings)]) {
    const id = keys.map((key) => budget[key]).join(':');
    const group = groups.get(id);
    if (group) group.count += 1;
    else groups.set(id, { budget, count: 1 });
  }
  return [...groups.values()];
}
