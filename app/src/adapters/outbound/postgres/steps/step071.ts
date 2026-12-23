import { deletionFileInsertFunction } from '../baseline/deletions.js';
import { finalizationViewSql } from '../baseline/evidence-views.js';
import { slotUpdateFunction } from '../baseline/outputs.js';

const replace = (sql: string) => sql.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION');

/**
 * Schema 70 to 71: SQLite migration 071, damaged output copies. The two guards and the finalization view as the
 * baseline states them; no table changes.
 */
export const damagedCopiesStepSql = `DROP VIEW output_finalization_evidence;
${finalizationViewSql}
${replace(slotUpdateFunction)}
${replace(deletionFileInsertFunction)}
`;
