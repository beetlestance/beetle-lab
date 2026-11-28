/**
 * Explicit Run deletion takes the Run's note with it. Migration 031 kept notes forever, so a
 * settlement purge of a noted Run left run_notes pointing at a deleted Run and its COMMIT failed.
 * A note row and its search postings may now be deleted only by the settlement purge of that
 * exact Run; every other delete is still refused, and automatic reclaim still skips noted Runs.
 */
const immutable = (table: string) =>
  ['INSERT', 'UPDATE']
    .map(
      (event) => `CREATE TRIGGER settlement_${table}_${event.toLowerCase()} BEFORE ${event} ON ${table}
 WHEN backend_settlement_active()=1 BEGIN SELECT RAISE(ABORT,'settlement original immutable');END;`,
    )
    .join('\n');
export const migration047 = `
DROP TRIGGER run_notes_retained;
CREATE TRIGGER run_notes_retained BEFORE DELETE ON run_notes
 WHEN backend_settlement_delete('run_notes',OLD.run_id) IS NOT 1
 BEGIN SELECT RAISE(ABORT,'retained run note'); END;
${immutable('run_notes')}
CREATE TRIGGER settlement_history_note_grams_delete BEFORE DELETE ON history_note_grams
 WHEN backend_settlement_active()=1 AND backend_settlement_delete('history_note_grams',OLD.run_id) IS NOT 1
 BEGIN SELECT RAISE(ABORT,'different settlement original');END;
${immutable('history_note_grams')}
PRAGMA user_version=47;
`;
