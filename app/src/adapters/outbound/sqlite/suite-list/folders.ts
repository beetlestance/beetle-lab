import type { SqlConnection, SqlOutputValue } from '../connection.js';
import { SUITE_GROUPS } from '@beetle/contracts/api';
import type { FolderSummary, SuiteGroup, WorkspaceScope } from '@beetle/contracts/api';
import { sqlIntegerColumn, sqlTextColumn } from '../sql-columns.js';
import { StorageError } from '../protocol.js';
import { latestRunHeaders } from './latest-run.js';
import { captureSuiteKey, compareSuiteKeys, publicGroup, suiteKeyColumns } from './statements.js';
import type { SuiteKey } from './statements.js';

type Row = Record<string, SqlOutputValue>;
const owner = 'organization_id=? AND workspace_id=?';
const marks = (count: number) => Array.from({ length: count }, () => '?').join(',');
const RUN_GROUPS = SUITE_GROUPS.filter((group) => group !== 'no_runs');
/** Direct suites per listed folder and stored group, read from the folder group index (no table rows). */
export function folderGroupCountSql(count: number): string {
  return `SELECT ${sqlTextColumn('folder_id', 45)},${sqlTextColumn('latest_group', 16)},${sqlIntegerColumn('n')} FROM
 (SELECT folder_id,latest_group,count(*) AS n FROM suites INDEXED BY suites_latest_folder_recent
 WHERE ${owner} AND folder_id IN (${marks(count)}) GROUP BY folder_id,latest_group) AS grouped`;
}
export function subfolderCountSql(count: number): string {
  return `SELECT ${sqlTextColumn('parent_id', 45)},${sqlIntegerColumn('n')} FROM (SELECT parent_id,count(*) AS n FROM folders
 INDEXED BY folders_children WHERE ${owner} AND parent_id IN (${marks(count)}) GROUP BY parent_id) AS children`;
}
/**
 * Newest latest Run of each run group in each listed folder: one index seek per pair, as one
 * compound read (one arm per folder, each a union of its group seeks), projected once outside.
 */
export function folderNewestSql(count: number): string {
  const seek = `SELECT id,folder_id,folded_name,latest_run_id,latest_requested_at,latest_group FROM suites
 INDEXED BY suites_latest_folder_recent WHERE ${owner} AND folder_id=? AND latest_group=?
 ORDER BY suites.latest_requested_at DESC,suites.id DESC LIMIT 1`;
  const arm = (index: number) =>
    `SELECT ${index} AS arm,${suiteKeyColumns} FROM (${RUN_GROUPS.map((_, group) => `SELECT * FROM (${seek}) AS g${group}`).join(' UNION ALL ')}) AS f${index}`;
  return Array.from({ length: count }, (_, index) => arm(index)).join(' UNION ALL ');
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new StorageError('unavailable');
  return value;
}
function byKey(rows: readonly Row[], key: string): Map<string, Row[]> {
  const result = new Map<string, Row[]>();
  for (const row of rows) {
    const value = row[key];
    const id = typeof value === 'string' ? value : String(value);
    result.set(id, [...(result.get(id) ?? []), row]);
  }
  return result;
}
function groups(rows: readonly Row[] = []): Record<SuiteGroup, number> {
  const result = Object.fromEntries(SUITE_GROUPS.map((group) => [group, 0])) as Record<SuiteGroup, number>;
  for (const row of rows) {
    const group = row.latest_group === 'no_revision' ? publicGroup('no_revision') : row.latest_group;
    if (typeof group !== 'string' || !(SUITE_GROUPS as readonly string[]).includes(group))
      throw new StorageError('unavailable');
    result[group as SuiteGroup] += count(row.n);
  }
  return result;
}
function newest(rows: readonly Row[] = []): SuiteKey | null {
  let best: SuiteKey | null = null;
  for (const row of rows) {
    const key = captureSuiteKey(row);
    if (best === null || compareSuiteKeys('recent_run', key, best) < 0) best = key;
  }
  return best;
}
function read(db: SqlConnection, scope: WorkspaceScope, folderIds: readonly string[]) {
  const scoped = (sql: string, values: string[]) =>
    db.prepare(sql).all(scope.organizationId, scope.workspaceId, ...values);
  const pairs = folderIds.flatMap((id) =>
    RUN_GROUPS.flatMap((group) => [scope.organizationId, scope.workspaceId, id, group]),
  );
  return {
    groups: byKey(scoped(folderGroupCountSql(folderIds.length), [...folderIds]), 'folder_id'),
    subfolders: byKey(scoped(subfolderCountSql(folderIds.length), [...folderIds]), 'parent_id'),
    newest: byKey(db.prepare(folderNewestSql(folderIds.length)).all(...pairs), 'arm'),
  };
}
/** One summary per listed folder (<=100), in five reads; the caller holds the read transaction. */
export function folderSummaries(
  db: SqlConnection,
  scope: WorkspaceScope,
  folderIds: readonly string[],
): FolderSummary[] {
  if (folderIds.length === 0) return [];
  const rows = read(db, scope, folderIds);
  const parts = folderIds.map((folderId, index) => ({
    folderId,
    counts: groups(rows.groups.get(folderId)),
    subfolders: count(rows.subfolders.get(folderId)?.[0]?.n ?? 0),
    latest: newest(rows.newest.get(String(index))),
  }));
  const latest = parts.filter((part) => part.latest !== null);
  const headers = latestRunHeaders(
    db,
    scope,
    latest.map((part) => part.latest!),
  );
  return parts.map((part) => ({
    folderId: part.folderId,
    suiteCount: SUITE_GROUPS.reduce((sum, group) => sum + part.counts[group], 0),
    subfolderCount: part.subfolders,
    groups: part.counts,
    latestRun: part.latest === null ? null : headers[latest.indexOf(part)]!,
  }));
}
