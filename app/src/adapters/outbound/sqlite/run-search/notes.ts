import type { SqlConnection } from '../connection.js';
import { foldRunSearchName, runSearchTerms, validateApi } from '@beetle/contracts/api';
import type { WorkspaceScope } from '@beetle/contracts/api';
import { captureNamespaceId } from '../namespace-rows.js';
import { sqlTextColumn } from '../sql-columns.js';
import { StorageError } from '../protocol.js';
import { capturePrefixKey, prefixKeyColumns } from './rows.js';
import { rowsById } from './batch.js';
import type { PrefixKey } from './rows.js';
const budget = 256;

/** Current notes of <=256 runs in one read: null without a row or for a cleared note. */
function currentNotes(
  db: SqlConnection,
  scope: WorkspaceScope,
  runIds: readonly string[],
): (id: string) => string | null {
  const columns = `${sqlTextColumn('run_id', 45)},${sqlTextColumn('note', 4000, true)}`;
  const rows = rowsById(db, { columns, table: 'run_notes', key: 'run_id', projected: 'run_id' }, scope, runIds);
  return (id) => {
    const row = rows.get(id);
    if (row === undefined || row.note === null) return null;
    if (!validateApi('RunNote', row.note).ok) throw new StorageError('unavailable');
    return row.note as string;
  };
}
/**
 * Same budget as names: the first term whose complete posting is <=256 runs selects
 * candidates, then each current note is verified against the whole literal. Every
 * term over budget fails `search_too_broad`; nothing is returned partially.
 */
export function matchingNoteRuns(db: SqlConnection, scope: WorkspaceScope, name: string): string[] {
  for (const term of runSearchTerms(name)) {
    const ids = db
      .prepare(
        `SELECT ${sqlTextColumn('run_id', 45, false, '', 'id')} FROM history_note_grams
      WHERE organization_id=? AND workspace_id=? AND term=? ORDER BY history_note_grams.run_id LIMIT ?`,
      )
      .all(scope.organizationId, scope.workspaceId, term, budget + 1)
      .map((row) => captureNamespaceId(row).id);
    if (ids.length > budget) continue;
    const currentNote = currentNotes(db, scope, ids);
    return ids.filter((id) => {
      const note = currentNote(id);
      return note !== null && foldRunSearchName(note).includes(name);
    });
  }
  throw new StorageError('search_too_broad');
}
/** One primary-key read of <=256 verified runs; filters and cursor apply after the bound. */
export function noteRunKeys(db: SqlConnection, scope: WorkspaceScope, name: string): PrefixKey[] {
  const ids = matchingNoteRuns(db, scope, name);
  const rows = rowsById(db, { columns: prefixKeyColumns, table: 'runs', key: 'id', projected: 'id' }, scope, ids);
  return ids.map((id) => {
    const row = rows.get(id);
    if (row === undefined) throw new StorageError('unavailable');
    return capturePrefixKey(row);
  });
}

/** Pinned selection can check its bounded rows directly, without global note postings. */
export function matchingPinnedNotes(
  db: SqlConnection,
  scope: WorkspaceScope,
  name: string,
  pins: readonly PrefixKey[],
): PrefixKey[] {
  const currentNote = currentNotes(
    db,
    scope,
    pins.map((row) => row.id),
  );
  return pins.filter((row) => {
    const note = currentNote(row.id);
    return note !== null && foldRunSearchName(note).includes(name);
  });
}
