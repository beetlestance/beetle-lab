import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

/**
 * Test-only corruption of one stored table, as an outside writer or damaged file would leave it.
 * The table's own guard triggers and CHECK constraints are suspended for this one statement and
 * restored afterwards (foreign keys too), so the production read path, not the write guard, is what refuses the row.
 */
export function corruptRow(db: DatabaseSync, table: string, sql: string, ...params: SQLInputValue[]): void {
  const triggers = db
    .prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name=?")
    .all(table)
    .map((row) => ({ name: String(row.name), sql: String(row.sql) }));
  const keys = db.prepare('PRAGMA foreign_keys').get()?.foreign_keys;
  for (const trigger of triggers) db.exec(`DROP TRIGGER "${trigger.name}"`);
  db.exec('PRAGMA ignore_check_constraints=ON');
  db.exec('PRAGMA foreign_keys=OFF');
  try {
    const changed = db.prepare(sql).run(...params).changes;
    if (Number(changed) < 1) throw Error(`Corruption fixture changed no ${table} row`);
  } finally {
    db.exec(`PRAGMA foreign_keys=${keys === 1 ? 'ON' : 'OFF'}`);
    db.exec('PRAGMA ignore_check_constraints=OFF');
    for (const trigger of triggers) db.exec(trigger.sql);
  }
}
