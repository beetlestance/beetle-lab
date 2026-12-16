import type { SqlConnection } from '../connection.js';
import type { Run, WorkspaceScope } from '@beetle/contracts/api';
import type { RunKey } from '../../../../ports/runs.js';
import type { RetentionFact } from '../../../../domain/retention/index.js';
import { inspectOutputDeletionCandidate } from '../output-deletion/index.js';
import { directFactRows } from '../output-deletion/fact-rows.js';
import type { DeletionFactRows } from '../output-deletion/fact-rows.js';
import { readHistorySummaries } from '../run-history/index.js';
import { StorageError } from '../protocol.js';
import { SemanticError } from '../../../../domain/namespaces/index.js';
export interface Header {
  readonly id: string;
  readonly requested_at: string;
  readonly version: number;
  readonly state: Run['state'];
  readonly outcome: Run['outcome'];
}
function matchHeader(run: Run, header: Header): void {
  if (
    run.version !== header.version ||
    run.state !== header.state ||
    run.outcome !== header.outcome ||
    run.requestedAt !== header.requested_at
  )
    throw new StorageError('unavailable');
}
/** One retention window's per-run reads, made set-based (window-reads.ts) or one run at a time. */
export interface FactReads {
  readonly runs: { get(key: RunKey): Run };
  logicalBytes(run: Run): number | null;
  cleanupInProgress(runId: string): boolean;
  readonly rows: DeletionFactRows;
}
export function directFactReads(db: SqlConnection, runs: { get(key: RunKey): Run }, scope: WorkspaceScope): FactReads {
  return {
    runs,
    logicalBytes: (run) => readHistorySummaries(db, scope, [run])[0]!.retainedLogicalBytes,
    cleanupInProgress: (runId) =>
      !!db.prepare('SELECT 1 FROM output_deletion_intents WHERE run_id=? LIMIT 1').get(runId),
    rows: directFactRows(db),
  };
}
/** One scoped positive metadata proof; no Begin, native call or credit. */
export function inspectRetentionFact(
  db: SqlConnection,
  scope: WorkspaceScope,
  header: Header,
  requestId: string,
  reads: FactReads,
): RetentionFact {
  const completed = ['finished', 'cancelled', 'errored'].includes(header.state) && header.outcome !== 'pending';
  const base = { requestedAt: header.requested_at, completed };
  try {
    const run = reads.runs.get({ scope, id: header.id });
    matchHeader(run, header);
    const logicalBytes = reads.logicalBytes(run);
    if (!completed) return { ...base, logicalBytes, protection: 'none' };
    if (run.pinned === true) return { ...base, logicalBytes, protection: 'pinned' };
    if (reads.cleanupInProgress(run.id)) return { ...base, logicalBytes, protection: 'cleanup_in_progress' };
    const request = { scope, runId: run.id, expectedRunVersion: run.version, requestId };
    const eligible = inspectOutputDeletionCandidate(db, reads.runs, request, reads.rows);
    if (eligible.logicalBytes !== logicalBytes) throw new StorageError('unavailable');
    return { ...base, logicalBytes, protection: 'none' };
  } catch (error) {
    if (!(error instanceof StorageError || error instanceof SemanticError)) throw error;
    return { ...base, logicalBytes: null, protection: 'unknown' };
  }
}
