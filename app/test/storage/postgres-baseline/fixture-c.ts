/**
 * Synthetic rows for the domain (c) trigger parity cases, committed after the domain (a) base
 * rows. Domain (c) rows mostly hang off P4b's runs, attempts and execution records, which this
 * branch's Postgres baseline lacks, so the committed (c) state is small: a name backfill cursor.
 * `sqliteOnly` rows run on SQLite alone (P4b's `FixtureRow` shape).
 */
import { id, ids } from './fixture.js';

export type FixtureRow = string | { readonly sqliteOnly: string };

export const idsC = {
  att1: id(0x200), run1: id(0x201), deletion1: id(0x202), request1: id(0x203), snapshot1: id(0x204), token1: id(0x205),
};

/** SQLite checks immediate FKs to P4b's parents (run_notes, execution records) at the statement. */
export const deferForeignKeys: FixtureRow = { sqliteOnly: 'PRAGMA defer_foreign_keys=ON' };

export const baseRowsC: readonly FixtureRow[] = [
  `INSERT INTO history_name_progress(organization_id,workspace_id) VALUES('${ids.org}','${ids.ws}')`,
];
