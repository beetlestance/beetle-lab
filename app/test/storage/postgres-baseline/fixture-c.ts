/**
 * Synthetic rows for the domain (c) trigger parity cases, committed after the domain (a) and (b)
 * base rows (`domains.ts`). Most (c) cases build their own rows inside the case; the committed
 * (c) state is small: a name backfill cursor and an empty note on P4b's first run.
 */
import type { FixtureRow } from './fixture-b.js';
import { idsB } from './fixture-b.js';
import { id, ids } from './fixture.js';

export const idsC = {
  att1: id(0x200), run1: id(0x201), deletion1: id(0x202), request1: id(0x203), snapshot1: id(0x204), token1: id(0x205), release1: id(0x206),
};

/** SQLite checks immediate FKs at the statement; a case probing a trigger on a row without parents defers them. */
export const deferForeignKeys: FixtureRow = { sqliteOnly: 'PRAGMA defer_foreign_keys=ON' };

export const baseRowsC: readonly FixtureRow[] = [
  `INSERT INTO run_notes(run_id,organization_id,workspace_id,version,note) VALUES('${idsB.run1}','${ids.org}','${ids.ws}',1,NULL)`,
  `INSERT INTO history_name_progress(organization_id,workspace_id) VALUES('${ids.org}','${ids.ws}')`,
];
