import { baselineDomains } from '../postgres/baseline/index.js';
import { MetadataMoveError, quoted } from './sides.js';
import type { ColumnType, MoveSide } from './sides.js';

/**
 * The tables a metadata move carries (plan P6): every baseline table, in baseline order, with its
 * columns and primary key read from the Postgres catalog of whichever end is Postgres. The
 * SQLite end must have exactly the same column names; the marker row and `beetle_meta` are not
 * carried (each target has its own), nor is `sqlite_sequence` (identity marks move apart).
 */
export interface MoveColumn {
  readonly name: string;
  readonly type: ColumnType;
}
export interface MoveTable {
  readonly name: string;
  readonly columns: readonly MoveColumn[];
  /** Primary key columns in key order: the page order of both ends. */
  readonly key: readonly string[];
  /** The identity column (SQLite AUTOINCREMENT), whose high-water mark moves too. */
  readonly identity: string | null;
}

export const MOVE_TABLES: readonly string[] = Object.freeze(baselineDomains.flatMap((domain) => domain.tables));

const TYPES: Readonly<Record<string, ColumnType>> = { text: 'text', bigint: 'bigint', integer: 'integer' };

function grouped<T>(rows: readonly Record<string, unknown>[], map: (row: Record<string, unknown>) => T) {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const table = String(row.table_name);
    out.set(table, [...(out.get(table) ?? []), map(row)]);
  }
  return out;
}

function column(row: Record<string, unknown>): MoveColumn & { identity: boolean } {
  const type = TYPES[String(row.data_type)];
  if (!type) throw new MetadataMoveError('shape');
  return { name: String(row.column_name), type, identity: row.is_identity === 'YES' };
}

/** The carried tables as the Postgres end's catalog declares them; a missing table is `shape`. */
export function catalogTables(postgres: MoveSide, names: readonly string[] = MOVE_TABLES): MoveTable[] {
  const columns = grouped(
    postgres.rows(
      `SELECT table_name, column_name, data_type, is_identity FROM information_schema.columns
        WHERE table_schema=current_schema() AND table_name=ANY(string_to_array($1::text, ','))
        ORDER BY table_name, ordinal_position`,
      [names.join(',')],
    ),
    column,
  );
  const keys = grouped(
    postgres.rows(
      `SELECT c.relname AS table_name, a.attname AS column_name FROM pg_index i
        JOIN pg_class c ON c.oid=i.indrelid JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=ANY(i.indkey)
        WHERE i.indisprimary AND c.relnamespace=current_schema()::regnamespace
        ORDER BY c.relname, array_position(i.indkey::int2[], a.attnum)`,
    ),
    (row) => String(row.column_name),
  );
  return names.map((name) => {
    const declared = columns.get(name);
    const key = keys.get(name);
    if (!declared?.length || !key?.length) throw new MetadataMoveError('shape');
    const identity = declared.filter((item) => item.identity).map((item) => item.name);
    if (identity.length > 1) throw new MetadataMoveError('shape');
    return Object.freeze({
      name,
      columns: Object.freeze(declared.map(({ name: columnName, type }) => ({ name: columnName, type }))),
      key: Object.freeze(key),
      identity: identity[0] ?? null,
    });
  });
}

/** Goes between an INSERT's columns and its rows: keeps identity values, also of a GENERATED ALWAYS column. */
export const keepIdentity = (side: Pick<MoveSide, 'dialect'>, table: MoveTable): string =>
  side.dialect === 'postgres' && table.identity ? ' OVERRIDING SYSTEM VALUE' : '';

/** The SQLite end has every carried table with exactly the catalog's column names. */
export function checkSqliteShape(sqlite: MoveSide, tables: readonly MoveTable[]): void {
  for (const table of tables) {
    const names = sqlite.rows(`PRAGMA table_info(${quoted(table.name)})`).map((row) => String(row.name));
    const expected = table.columns.map((item) => item.name);
    if (names.length !== expected.length || [...names].sort().join() !== [...expected].sort().join())
      throw new MetadataMoveError('shape');
  }
}
