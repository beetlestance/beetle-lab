import { runSearchTerms } from '@beetle/contracts/api';

/**
 * The history search postings that SQLite's fold triggers write, computed in the application for
 * PostgreSQL, which has no `history_search_terms` callback (plan P4c; P5 wires this into the
 * folder, Suite and Run-note writes). Pure: no SQL and no I/O.
 *
 * SQLite: `folders_history_insert`/`suites_history_insert` insert the grams of `folded_name`;
 * `*_history_rename` (when `folded_name` changes) delete the entity's grams and insert the new
 * ones; `run_notes_history_insert`/`_update` (when `note` changes) do the same for a note, with no
 * grams for a NULL note; `folders_history_delete`/`suites_history_delete` stay database triggers.
 * Each insert is `INSERT OR IGNORE … SELECT value FROM json_each(history_search_terms(text))`,
 * so the rows are `runSearchTerms(text)` less any term the `length(term)=3` CHECK ignores: SQLite's
 * `length` stops at a NUL, and Postgres text cannot hold one. Over 4,096 scalars,
 * `runSearchTerms` throws, as the SQLite callback does, and the write must fail.
 */
export function historyGramTerms(text: string): string[] {
  return runSearchTerms(text).filter((term) => !term.includes('\u0000'));
}

export interface NameGramOwner {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly kind: 'folder' | 'suite';
  readonly entityId: string;
}

/** history_name_grams rows, in its column order. */
export type NameGramRow = readonly [
  organizationId: string,
  workspaceId: string,
  kind: 'folder' | 'suite',
  entityId: string,
  term: string,
];

/** The history_name_grams rows for a folder or Suite whose `folded_name` is `foldedName`. */
export function nameGramRows(owner: NameGramOwner, foldedName: string): NameGramRow[] {
  return historyGramTerms(foldedName).map((term) => [
    owner.organizationId,
    owner.workspaceId,
    owner.kind,
    owner.entityId,
    term,
  ]);
}

export interface NoteGramOwner {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly runId: string;
}

/** history_note_grams rows, in its column order. */
export type NoteGramRow = readonly [organizationId: string, workspaceId: string, runId: string, term: string];

/** The history_note_grams rows for a Run note; none for a NULL note. */
export function noteGramRows(owner: NoteGramOwner, note: string | null): NoteGramRow[] {
  if (note === null) return [];
  return historyGramTerms(note).map((term) => [owner.organizationId, owner.workspaceId, owner.runId, term]);
}
