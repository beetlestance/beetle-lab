import type { SqlConnection } from './connection.js';
import type { Budget, Run, SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import { requireRule } from '../../../domain/namespaces/index.js';
import type { OrganizationCapacity } from '../../../domain/settings/index.js';
import { lower } from './input-values.js';
import { StorageError } from './protocol.js';
import { captureRunRow, runColumns } from './run-row.js';

const TERMINAL: readonly string[] = ['finished', 'cancelled', 'errored'];
const LIMITS = ['cpuMillis', 'memoryBytes', 'pids', 'timeoutMs', 'outputBytes'] as const;

/**
 * The Run a retry copies (decision 050): terminal, not admitted for removal, read inside the
 * receipt transaction. Its snapshot is the immutable intake record; the row is never written.
 */
export function readRetrySource(db: SqlConnection, scope: WorkspaceScope, id: string): Run {
  const row = db
    .prepare(`SELECT ${runColumns} FROM runs WHERE organization_id=? AND workspace_id=? AND id=?`)
    .get(scope.organizationId, scope.workspaceId, lower(id));
  requireRule(row !== undefined, 'not_found');
  const source = captureRunRow(row, { scope, id });
  if (!TERMINAL.includes(source.state) || source.outcome === 'pending') throw new StorageError('run_active');
  if (db.prepare('SELECT 1 FROM output_deletion_intents WHERE run_id=? LIMIT 1').get(source.id))
    throw new StorageError('cleanup_in_progress');
  return source;
}

/** The pinned revision must still be the one the source Run recorded, byte for byte. */
export function requireSameRevision(source: Run, revision: SuiteRevision): void {
  if (revision.digest !== source.revisionDigest || revision.suiteId !== source.suiteId)
    throw new StorageError('unavailable');
}

/**
 * The copied budget is admitted only if it still fits the installation's per-run ceilings and
 * the organisation's capacity today; otherwise the installation cannot run it.
 */
export function requireBudgetFits(
  budget: Budget,
  limits: { readonly ceilings: Budget; readonly capacity: OrganizationCapacity },
): void {
  const fits =
    LIMITS.every((key) => budget[key] <= limits.ceilings[key]) &&
    budget.cpuMillis <= limits.capacity.cpuMillis &&
    budget.memoryBytes <= limits.capacity.memoryBytes;
  requireRule(fits, 'capacity_unavailable');
}

/** The new Run: the source's recorded inputs, fresh identities, this admission's requester. */
export function retriedRun(
  source: Run,
  fresh: {
    id: string;
    attemptId: string;
    requestedAt: string;
    requestedBy: string | null;
    engine: Run['engine'];
    runOn: Run['runOn'];
  },
): Run {
  return {
    id: lower(fresh.id),
    scope: source.scope,
    version: 1,
    suiteId: source.suiteId,
    revisionId: source.revisionId,
    revisionDigest: source.revisionDigest,
    requestedAt: fresh.requestedAt,
    requestedBy: fresh.requestedBy,
    state: 'queued',
    outcome: 'pending',
    validationStatus: 'pending',
    activeAttemptId: lower(fresh.attemptId),
    cancellationRequested: false,
    reason: null,
    engine: fresh.engine,
    budget: source.budget,
    ...(source.recordings ? { recordings: source.recordings } : {}),
    executionPolicy: source.executionPolicy,
    settingsVersions: source.settingsVersions,
    retryOf: source.id,
    ...(source.environment ? { environment: source.environment } : {}),
    ...(fresh.runOn ? { runOn: fresh.runOn } : {}),
  };
}
