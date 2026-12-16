import type { SqlConnection } from '../connection.js';
import type { Run, WorkspaceScope } from '@beetle/contracts/api';
import type { RunKey } from '../../../../ports/runs.js';
import { sameScope } from '../../../../domain/namespaces/index.js';
import { projectRuns } from '../run-projection.js';
import { readHistorySummaries } from '../run-history/index.js';
import { batchedFactRows } from '../output-deletion/fact-rows.js';
import { normalizedScope } from '../suites.js';
import { directFactReads } from './facts.js';
import type { FactReads, Header } from './facts.js';

type Outcome = { run: Run } | { error: unknown };
function settle(project: () => Run): Outcome {
  try {
    return { run: project() };
  } catch (error) {
    return { error };
  }
}
/** Each window run's projection, computed once; a failed one rethrows its own error every time. */
export function cachedRuns(
  db: SqlConnection,
  runs: { get(key: RunKey): Run },
  scope: WorkspaceScope,
  ids: readonly string[],
) {
  const projected = projectRuns(db, scope, ids);
  const outcomes = new Map(ids.map((id, index) => [id, settle(projected[index]!)]));
  const get = (key: RunKey): Run => {
    const outcome = sameScope(key.scope, scope) ? outcomes.get(key.id.toLowerCase()) : undefined;
    if (outcome === undefined) return runs.get(key);
    if ('error' in outcome) throw outcome.error;
    return outcome.run;
  };
  const settled = [...outcomes.values()].flatMap((outcome) => ('run' in outcome ? [outcome.run] : []));
  return { get, settled };
}
/** Retained bytes of every projected run in one read; a damaged row sends each run to its own read. */
function summaryBytes(db: SqlConnection, scope: WorkspaceScope, runs: readonly Run[]): Map<string, number | null> {
  try {
    const summaries = readHistorySummaries(db, scope, runs);
    return new Map(runs.map((run, index) => [run.id, summaries[index]!.retainedLogicalBytes]));
  } catch {
    return new Map();
  }
}
function intents(db: SqlConnection, ids: readonly string[]): Set<string> {
  if (ids.length === 0) return new Set();
  const marks = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT run_id FROM output_deletion_intents WHERE run_id IN (${marks})`).all(...ids);
  return new Set(rows.map((row) => String(row.run_id)));
}
/**
 * The per-run reads of a retention window (<=100 headers), set-based: four Run projection
 * reads, one history-summary read, one cleanup-intent read and five deletion-fact reads in
 * all. Every answer equals what the direct read of that one run returns.
 */
export function windowFactReads(
  db: SqlConnection,
  runs: { get(key: RunKey): Run },
  owner: WorkspaceScope,
  headers: readonly Header[],
): FactReads {
  const scope = normalizedScope(owner);
  const ids = headers.map((header) => header.id.toLowerCase());
  const direct = directFactReads(db, runs, scope);
  if (ids.length === 0) return direct;
  const cached = cachedRuns(db, runs, scope, ids);
  const bytes = summaryBytes(db, scope, cached.settled);
  const cleanup = intents(db, ids);
  const known = new Set(ids);
  return {
    runs: { get: cached.get },
    logicalBytes: (run) => (bytes.has(run.id) ? bytes.get(run.id)! : direct.logicalBytes(run)),
    cleanupInProgress: (runId) => (known.has(runId) ? cleanup.has(runId) : direct.cleanupInProgress(runId)),
    rows: batchedFactRows(
      db,
      cached.settled.map((run) => run.activeAttemptId),
    ),
  };
}
