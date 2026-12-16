import type { SqlConnection, SqlOutputValue } from '../connection.js';
import { suiteGroupOf, validateApi } from '@beetle/contracts/api';
import type { SuiteLatestRun, WorkspaceScope } from '@beetle/contracts/api';
import { sqlTextColumn } from '../sql-columns.js';
import { StorageError } from '../protocol.js';
import { attemptTimes, runTimeRows } from '../run-projection.js';
import { latestRunPresentation } from './presentation.js';
import { publicGroup } from './statements.js';
import type { SuiteKey } from './statements.js';

type Row = Record<string, SqlOutputValue>;
const latestRunColumns = [
  sqlTextColumn('id', 45, false, 'r.'),
  sqlTextColumn('suite_id', 45, false, 'r.'),
  sqlTextColumn('state', 64, false, 'r.'),
  sqlTextColumn('outcome', 64, false, 'r.'),
  sqlTextColumn('requested_at', 40, false, 'r.'),
  sqlTextColumn('active_attempt_id', 45, false, 'r.'),
  sqlTextColumn('history_summary_json', 2048, true, 'r.'),
  sqlTextColumn('name', 512, false, 's.', 'suite_name'),
].join(',');
/** Scoped latest-run headers of <=100 runs, keyed by the bound run id. */
export function latestRunHeaderSql(count: number): string {
  const marks = Array.from({ length: count }, () => '?').join(',');
  return `SELECT r.id AS listed,${latestRunColumns} FROM runs r JOIN suites s
  ON s.id=r.suite_id AND s.organization_id=r.organization_id AND s.workspace_id=r.workspace_id
  WHERE r.organization_id=? AND r.workspace_id=? AND r.id IN (${marks})`;
}
function header(scope: WorkspaceScope, key: SuiteKey, row: Row | undefined, times: Map<string, Row[]>) {
  if (row === undefined) throw new StorageError('unavailable');
  const startedAt = (run: { id: string; activeAttemptId: string }) =>
    attemptTimes(times, run.activeAttemptId, run.id).startedAt;
  const parsed = validateApi('SuiteLatestRun', {
    suiteId: row.suite_id,
    runId: row.id,
    state: row.state,
    outcome: row.outcome,
    requestedAt: row.requested_at,
    suiteName: row.suite_name,
    ...latestRunPresentation(scope, row, startedAt),
  });
  if (
    !parsed.ok ||
    parsed.value.suiteId !== key.id ||
    parsed.value.suiteName.trim() !== parsed.value.suiteName ||
    parsed.value.requestedAt !== key.latest_requested_at ||
    suiteGroupOf(parsed.value) !== publicGroup(key.latest_group)
  )
    throw new StorageError('unavailable');
  return parsed.value;
}
/**
 * Scoped latest-run headers and bounded presentation for <=100 suite keys, checked against
 * each stored derivation: one header read and one runtime-event read for the whole page.
 * A key fails on its own row, in the caller's order.
 */
export function latestRunHeaders(
  db: SqlConnection,
  scope: WorkspaceScope,
  keys: readonly SuiteKey[],
): (SuiteLatestRun | null)[] {
  const ids = [...new Set(keys.flatMap((key) => (key.latest_run_id === null ? [] : [key.latest_run_id])))];
  if (ids.length === 0) return keys.map(() => null);
  const rows = new Map<string, Row>();
  for (const row of db.prepare(latestRunHeaderSql(ids.length)).all(scope.organizationId, scope.workspaceId, ...ids))
    if (typeof row.listed === 'string') rows.set(row.listed, row);
  const attempts = [...rows.values()].flatMap((row) =>
    typeof row.active_attempt_id === 'string' ? [row.active_attempt_id] : [],
  );
  const times = runTimeRows(db, scope, attempts);
  return keys.map((key) =>
    key.latest_run_id === null ? null : header(scope, key, rows.get(key.latest_run_id), times),
  );
}
