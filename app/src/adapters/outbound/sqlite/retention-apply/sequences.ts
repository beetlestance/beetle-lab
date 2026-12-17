import type { SqlConnection } from '../connection.js';
import { requireFact } from '../retention-accounting/facts.js';
/**
 * Plan P7: on PostgreSQL the identity sequences stand for `sqlite_sequence` (as the metadata
 * move's identity marks do): one row per table whose identity has issued a value, with the last
 * value issued. Like SQLite's, a sequence never goes back, and a rolled-back insert still spends.
 */
const POSTGRES_SEQUENCES = `SELECT name,seq FROM (SELECT c.table_name AS name,
 pg_sequence_last_value(pg_get_serial_sequence(c.table_name,c.column_name)) AS seq
 FROM information_schema.columns c WHERE c.table_schema=current_schema() AND c.is_identity='YES') s
 WHERE seq IS NOT NULL ORDER BY name LIMIT 129`;
const postgres = (db: SqlConnection) => (db as { readonly dialect?: unknown }).dialect === 'postgres';
/** SQLite's internal sequence table cannot have user triggers; verify it explicitly. */
export function sequenceState(db: SqlConnection) {
  const rows = db
    .prepare(postgres(db) ? POSTGRES_SEQUENCES : 'SELECT name,seq FROM sqlite_sequence ORDER BY name LIMIT 129')
    .all();
  requireFact(rows.length <= 128, 'unavailable');
  const values = new Map<string, number>();
  for (const row of rows) {
    const seq = typeof row.seq === 'string' && /^[0-9]{1,16}$/u.test(row.seq) ? Number(row.seq) : row.seq;
    requireFact(
      typeof row.name === 'string' && typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0,
      'unavailable',
    );
    values.set(row.name, seq);
  }
  return values;
}
export function expectedSequences(before: ReadonlyMap<string, number>, count: number) {
  const expected = new Map(before);
  const prior = expected.get('output_deletion_intents') ?? 0;
  requireFact(prior <= Number.MAX_SAFE_INTEGER - count);
  expected.set('output_deletion_intents', prior + count);
  return expected;
}
export function verifySequences(db: SqlConnection, expected: ReadonlyMap<string, number>): void {
  const actual = sequenceState(db);
  requireFact(actual.size === expected.size);
  for (const [key, value] of expected) requireFact(actual.get(key) === value);
}
