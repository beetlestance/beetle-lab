import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { expect } from 'vitest';
import { safeCode } from '../../src/adapters/outbound/sqlite/safe-code.js';

/**
 * Test-only: runs `work` with one table's guard triggers and CHECK constraints suspended (foreign
 * keys too), then restores them. Used to corrupt a stored row, and to prove that a pre-write
 * application check refuses on its own when the trigger that backs it is absent.
 */
export function withoutGuards<T>(db: DatabaseSync, table: string, work: () => T): T {
  const triggers = db
    .prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name=?")
    .all(table)
    .map((row) => ({ name: String(row.name), sql: String(row.sql) }));
  const keys = db.prepare('PRAGMA foreign_keys').get()?.foreign_keys;
  for (const trigger of triggers) db.exec(`DROP TRIGGER "${trigger.name}"`);
  db.exec('PRAGMA ignore_check_constraints=ON');
  db.exec('PRAGMA foreign_keys=OFF');
  try {
    return work();
  } finally {
    db.exec(`PRAGMA foreign_keys=${keys === 1 ? 'ON' : 'OFF'}`);
    db.exec('PRAGMA ignore_check_constraints=OFF');
    for (const trigger of triggers) db.exec(trigger.sql);
  }
}

/**
 * Test-only corruption of one stored table, as an outside writer or damaged file would leave it.
 * The table's own guard triggers and CHECK constraints are suspended for this one statement and
 * restored afterwards (foreign keys too), so the production read path, not the write guard, is what refuses the row.
 */
export function corruptRow(db: DatabaseSync, table: string, sql: string, ...params: SQLInputValue[]): void {
  withoutGuards(db, table, () => {
    const changed = db.prepare(sql).run(...params).changes;
    if (Number(changed) < 1) throw Error(`Corruption fixture changed no ${table} row`);
  });
}

/** Asserts that `work` refuses exactly as SQLite's `RAISE(ABORT, message)` does: same code, errcode and text. */
export function expectTriggerRefusal(work: () => unknown, message: string): void {
  let caught: unknown;
  try {
    work();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect(caught).toMatchObject({ code: 'ERR_SQLITE_ERROR', errcode: 1811, errstr: 'constraint failed', message });
  expect(safeCode(caught)).toBe('conflict');
}
