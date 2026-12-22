import { evidenceViewsSql } from '../baseline/evidence-views.js';

/** Schema 62 to 63: the two closure views as SQLite migration 063 made them; no table changes. */
export const closureViewsSql = `DROP VIEW output_absence_evidence;
DROP VIEW output_finalization_evidence;
${evidenceViewsSql}`;
