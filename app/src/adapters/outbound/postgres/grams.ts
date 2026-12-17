import type { SqlConnection } from '../sqlite/connection.js';
import { nameGramRows, noteGramRows } from './history-grams.js';
import type { NameGramOwner, NoteGramOwner } from './history-grams.js';

/**
 * The history search postings on Postgres (plan P5). SQLite's six fold triggers call the
 * `history_search_terms` callback; the Postgres baseline leaves them out (`deferredTriggers`), so
 * the adapter writes the same rows here, in the same transaction, right after the write a trigger
 * would follow. On SQLite every function is a no-op: its triggers stay authoritative.
 */
const ROWS_PER_STATEMENT = 200;

export function isPostgres(db: SqlConnection): boolean {
  return (db as { readonly dialect?: unknown }).dialect === 'postgres';
}

function insertRows(db: SqlConnection, table: string, columns: string, rows: readonly (readonly string[])[]): void {
  for (let start = 0; start < rows.length; start += ROWS_PER_STATEMENT) {
    const batch = rows.slice(start, start + ROWS_PER_STATEMENT);
    const tuple = `(${batch[0]!.map(() => '?').join(',')})`;
    db.prepare(`INSERT OR IGNORE INTO ${table}(${columns}) VALUES ${batch.map(() => tuple).join(',')}`).run(
      ...batch.flat(),
    );
  }
}

function deleteNameGrams(db: SqlConnection, owner: NameGramOwner): void {
  db.prepare(
    'DELETE FROM history_name_grams WHERE organization_id=? AND workspace_id=? AND kind=? AND entity_id=?',
  ).run(owner.organizationId, owner.workspaceId, owner.kind, owner.entityId);
}

/**
 * After a folder or Suite insert (`previous` absent: `*_history_insert`) or an update
 * (`*_history_rename`, only when the folded name changed; `previous` undefined when unknown).
 */
export function writeNameGrams(
  db: SqlConnection,
  owner: NameGramOwner,
  foldedName: string,
  change: { readonly kind: 'insert' } | { readonly kind: 'update'; readonly previous?: string },
): void {
  if (!isPostgres(db)) return;
  if (change.kind === 'update') {
    if (change.previous === foldedName) return;
    deleteNameGrams(db, owner);
  }
  insertRows(
    db,
    'history_name_grams',
    'organization_id,workspace_id,kind,entity_id,term',
    nameGramRows(owner, foldedName),
  );
}

/** After a Run note insert (`run_notes_history_insert`) or a changed note (`_update`). */
export function writeNoteGrams(
  db: SqlConnection,
  owner: NoteGramOwner,
  note: string | null,
  change: { readonly kind: 'insert' } | { readonly kind: 'update'; readonly previous: string | null },
): void {
  if (!isPostgres(db)) return;
  if (change.kind === 'update') {
    if (change.previous === note) return;
    db.prepare('DELETE FROM history_note_grams WHERE run_id=?').run(owner.runId);
  }
  insertRows(db, 'history_note_grams', 'organization_id,workspace_id,run_id,term', noteGramRows(owner, note));
}
