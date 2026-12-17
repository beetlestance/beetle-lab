import { DatabaseSync } from 'node:sqlite';
import { initialize } from '../sqlite/schema.js';
import { MetadataMoveError, quoted } from './sides.js';
import type { MoveSide } from './sides.js';
import type { MoveTable } from './tables.js';

/**
 * Opening a target for a copy and closing it again (plan P6). Inside the copy's one transaction,
 * the schema's own triggers are set aside, since every row arrives as it already stood and the
 * derived rows (counts, grams, fences) come with it, and foreign keys wait until the end. Both
 * come back before the target is verified and committed.
 *
 * Postgres: `DISABLE TRIGGER USER` (the table owner may; setup created the tables), and the
 * non-deferrable foreign keys become deferrable for the copy, then exactly as they were.
 * SQLite: the trigger definitions are kept, dropped and recreated, under `defer_foreign_keys`.
 */
export interface PreparedTarget {
  /** Postgres: the foreign keys made deferrable; SQLite: the triggers set aside. */
  readonly restore: readonly { readonly name: string; readonly sql: string }[];
}

export function preparePostgresTarget(side: MoveSide, tables: readonly MoveTable[]): PreparedTarget {
  const keys = side.rows(
    `SELECT conrelid::regclass::text AS relation, conname FROM pg_constraint
      WHERE contype='f' AND connamespace=current_schema()::regnamespace AND NOT condeferrable ORDER BY 1,2`,
  );
  const restore = keys.map((row) => ({ name: String(row.relation), sql: quoted(String(row.conname)) }));
  side.script(
    [
      ...tables.map((table) => `ALTER TABLE ${quoted(table.name)} DISABLE TRIGGER USER;`),
      ...restore.map((key) => `ALTER TABLE ${key.name} ALTER CONSTRAINT ${key.sql} DEFERRABLE INITIALLY DEFERRED;`),
      'SET CONSTRAINTS ALL DEFERRED;',
    ].join('\n'),
  );
  return { restore };
}

/** Foreign keys checked now, then the keys and triggers exactly as the baseline made them. */
export function finishPostgresTarget(side: MoveSide, tables: readonly MoveTable[], prepared: PreparedTarget): void {
  side.script(
    [
      'SET CONSTRAINTS ALL IMMEDIATE;',
      ...prepared.restore.map((key) => `ALTER TABLE ${key.name} ALTER CONSTRAINT ${key.sql} NOT DEFERRABLE;`),
      ...tables.map((table) => `ALTER TABLE ${quoted(table.name)} ENABLE TRIGGER USER;`),
    ].join('\n'),
  );
}

/** A new SQLite metadata file at this release's schema, through the migration chain. */
export function createSqliteTarget(path: string): DatabaseSync {
  initialize(path).close();
  return new DatabaseSync(path, { timeout: 100, enableForeignKeyConstraints: true });
}

export function prepareSqliteTarget(side: MoveSide): PreparedTarget {
  const triggers = side.rows("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY rowid");
  const restore = triggers.map((row) => ({ name: String(row.name), sql: String(row.sql) }));
  side.script(restore.map((trigger) => `DROP TRIGGER ${quoted(trigger.name)};`).join('\n'));
  side.script('PRAGMA defer_foreign_keys=ON;');
  return { restore };
}

export function finishSqliteTarget(side: MoveSide, prepared: PreparedTarget): void {
  for (const trigger of prepared.restore) side.script(`${trigger.sql};`);
  if (side.rows('PRAGMA foreign_key_check').length) throw new MetadataMoveError('mismatch');
}
