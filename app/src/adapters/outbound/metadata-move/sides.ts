import type { DatabaseSync } from 'node:sqlite';
import type { SqlRow } from '../sqlite/connection.js';
import type { PostgresConnection } from '../postgres/connection.js';

/**
 * One end of a metadata move (plan P6), as plain SQL the move builds itself: SQLite through
 * `node:sqlite`, Postgres through the bridge's native statements (no translator), so each value
 * keeps the type its column declares. Placeholders are `?` on SQLite and `$n::type` on Postgres.
 */
export type MoveValue = string | number | bigint | null;
export type ColumnType = 'text' | 'bigint' | 'integer';

export interface MoveSide {
  readonly dialect: 'sqlite' | 'postgres';
  rows(sql: string, values?: readonly MoveValue[]): SqlRow[];
  run(sql: string, values?: readonly MoveValue[]): void;
  script(sql: string): void;
}

export class MetadataMoveError extends Error {
  /** `shape`: the two schemas differ; `mismatch`: a copy that does not verify; `value`: a value no column type holds. */
  constructor(readonly reason: 'shape' | 'mismatch' | 'value') {
    super('Metadata move refused');
    this.name = 'MetadataMoveError';
  }
}

function moveValue(value: unknown): MoveValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint')
    return value;
  throw new MetadataMoveError('value');
}

export function sqliteSide(db: DatabaseSync): MoveSide {
  return {
    dialect: 'sqlite',
    rows: (sql, values = []) => db.prepare(sql).all(...values) as SqlRow[],
    run: (sql, values = []) => void db.prepare(sql).run(...values),
    script: (sql) => db.exec(sql),
  };
}

export function postgresSide(db: PostgresConnection): MoveSide {
  return {
    dialect: 'postgres',
    rows: (sql, values = []) => db.queryNative(sql, values.map(moveValue)),
    run: (sql, values = []) => void db.queryNative(sql, values.map(moveValue)),
    script: (sql) => db.execNative(sql),
  };
}

/** A double-quoted identifier; the move only names baseline tables and columns. */
export function quoted(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new MetadataMoveError('shape');
  return `"${name}"`;
}

/** The placeholder for the `index`th value (from 1) of a column. */
export function placeholder(side: MoveSide, index: number, type: ColumnType): string {
  return side.dialect === 'postgres' ? `$${index}::${type}` : '?';
}

/** A row's value checked against what the move can carry. */
export function cell(row: SqlRow, column: string): MoveValue {
  return moveValue(row[column]);
}
