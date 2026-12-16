import { captureSearchCandidate, captureSearchDocument, captureSearchName, documentColumns } from './rows.js';
import type { SearchCandidate as Candidate } from './rows.js';
import { captureNamespaceId, namespaceIdColumn } from '../namespace-rows.js';
import { sqlTextColumn } from '../sql-columns.js';
import type { SqlConnection } from '../connection.js';
import { foldRunSearchName, runSearchTerms } from '@beetle/contracts/api';
import type { WorkspaceScope } from '@beetle/contracts/api';
import { StorageError } from '../protocol.js';
import { marks, rowsById } from './batch.js';
const budget = 256;
export function workspaceNameMatches(db: SqlConnection, scope: WorkspaceScope, name: string): boolean {
  const row = db
    .prepare(`SELECT ${sqlTextColumn('name', 512)} FROM workspaces WHERE organization_id=? AND id=?`)
    .get(scope.organizationId, scope.workspaceId);
  if (!row) throw new StorageError('not_found');
  return foldRunSearchName(captureSearchName(row.name)).includes(name);
}
/** Current documents of one kind for a verified posting: one read for <=256 ids. */
function documents(db: SqlConnection, scope: WorkspaceScope, table: 'suites' | 'folders', rows: readonly Candidate[]) {
  const kind = table === 'suites' ? 'suite' : 'folder';
  const ids = rows.filter((row) => row.kind === kind).map((row) => row.entity_id);
  return rowsById(db, { columns: documentColumns, table, key: 'id', projected: 'id' }, scope, ids);
}
/** Select a complete bounded posting, then verify the entire literal against current names. */
function candidates(db: SqlConnection, scope: WorkspaceScope, name: string, suitesOnly = false): Candidate[] {
  for (const term of runSearchTerms(name)) {
    const rows = db
      .prepare(
        `SELECT ${sqlTextColumn('kind', 8)},${sqlTextColumn('entity_id', 45)} FROM history_name_grams
      WHERE organization_id=? AND workspace_id=? AND term=? ${suitesOnly ? "AND kind='suite'" : ''}
      ORDER BY history_name_grams.kind,history_name_grams.entity_id LIMIT ?`,
      )
      .all(scope.organizationId, scope.workspaceId, term, budget + 1)
      .map(captureSearchCandidate);
    if (rows.length > budget) continue;
    const current = { suite: documents(db, scope, 'suites', rows), folder: documents(db, scope, 'folders', rows) };
    return rows.filter((row) => {
      const document = current[row.kind].get(row.entity_id);
      return document !== undefined && foldRunSearchName(captureSearchDocument(document).folded_name).includes(name);
    });
  }
  throw new StorageError('search_too_broad');
}
/** Suite-name-only search: same postings, folding and budget; folder names never match. */
export function matchingSuiteNames(db: SqlConnection, scope: WorkspaceScope, name: string): string[] {
  return candidates(db, scope, name, true).map((row) => row.entity_id);
}
/**
 * Rows not yet in `known`, refusing once `known` would pass the budget. `rows` came from a
 * read limited to budget+1+known.size: rows already known never grow the set, so a full read
 * proves overflow and a shorter one is complete.
 */
function addBounded(known: Set<string>, rows: readonly { id: string }[], limit: number): string[] {
  if (rows.length >= limit) throw new StorageError('search_too_broad');
  const added = rows.map((row) => row.id).filter((id) => !known.has(id));
  for (const id of added) known.add(id);
  if (known.size > budget) throw new StorageError('search_too_broad');
  return [...new Set(added)];
}
/** Folders and suites below a set of folders, one statement per level plus one for suites. */
function contained(
  db: SqlConnection,
  scope: WorkspaceScope,
  table: 'folders' | 'suites',
  parents: readonly string[],
  known: number,
) {
  const index = table === 'folders' ? 'folders_children' : 'suites_history_folder';
  const parent = table === 'folders' ? 'parent_id' : 'folder_id';
  const limit = budget + 1 + known;
  const rows = db
    .prepare(
      `SELECT ${namespaceIdColumn} FROM ${table} INDEXED BY ${index}
      WHERE organization_id=? AND workspace_id=? AND ${parent} IN (${marks(parents.length)}) LIMIT ?`,
    )
    .all(scope.organizationId, scope.workspaceId, ...parents, limit)
    .map(captureNamespaceId);
  return { rows, limit };
}
/** Current folder ancestry expands through covering indexes; no denormalized Run paths. */
export function matchingSuites(db: SqlConnection, scope: WorkspaceScope, name: string): string[] {
  const matched = candidates(db, scope, name);
  const suites = new Set(matched.filter((row) => row.kind === 'suite').map((row) => row.entity_id));
  const folders = new Set(matched.filter((row) => row.kind === 'folder').map((row) => row.entity_id));
  for (let frontier = [...folders]; frontier.length > 0;) {
    const level = contained(db, scope, 'folders', frontier, folders.size);
    frontier = addBounded(folders, level.rows, level.limit);
  }
  if (folders.size > 0) {
    const inside = contained(db, scope, 'suites', [...folders], suites.size);
    addBounded(suites, inside.rows, inside.limit);
  }
  return [...suites];
}
