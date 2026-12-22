import type { SqlRow } from '../sqlite/connection.js';
import { TableDigester } from './digest.js';
import type { TableDigest } from './digest.js';
import { cell, placeholder, quoted } from './sides.js';
import type { MoveSide, MoveValue } from './sides.js';
import { keepIdentity } from './tables.js';
import type { MoveTable } from './tables.js';

/**
 * Pages and copies of one table (plan P6). Pages follow the primary key (`(k…) > (last…)`), at
 * most `PAGE_ROWS` rows, so neither end holds a table in memory. The largest row (a 2 MiB
 * receipt) times a page is about 100 MiB: it fits setup's 256 MiB helper, which runs the move,
 * not the backend's 32 MiB one (metadata-move-heap.test.ts). The target's rows are inserted with the
 * same page, as one multi-row `INSERT`.
 */
export const PAGE_ROWS = 50;

const columnList = (table: MoveTable) => table.columns.map((column) => quoted(column.name)).join(',');

function pageSql(side: MoveSide, table: MoveTable, first: boolean): string {
  const keys = table.key.map(quoted).join(',');
  const types = new Map(table.columns.map((column) => [column.name, column.type]));
  const after = table.key.map((key, index) => placeholder(side, index + 1, types.get(key)!)).join(',');
  const where = first ? '' : ` WHERE (${keys}) > (${after})`;
  return `SELECT ${columnList(table)} FROM ${quoted(table.name)}${where} ORDER BY ${keys} LIMIT ${PAGE_ROWS}`;
}

/** Every row of `table`, page by page in key order. */
export function* pages(side: MoveSide, table: MoveTable): Generator<SqlRow[]> {
  let after: MoveValue[] | null = null;
  for (;;) {
    const rows = side.rows(pageSql(side, table, after === null), after ?? []);
    if (rows.length) yield rows;
    if (rows.length < PAGE_ROWS) return;
    const last = rows.at(-1)!;
    after = table.key.map((key) => cell(last, key));
  }
}

function insertRows(target: MoveSide, table: MoveTable, rows: readonly SqlRow[]): void {
  const values: MoveValue[] = [];
  const tuples = rows.map((row) => {
    const marks = table.columns.map((column) => {
      values.push(cell(row, column.name));
      return placeholder(target, values.length, column.type);
    });
    return `(${marks.join(',')})`;
  });
  const into = `${quoted(table.name)}(${columnList(table)})${keepIdentity(target, table)}`;
  target.run(`INSERT INTO ${into} VALUES ${tuples.join(',')}`, values);
}

/** Replaces the target table's rows with the source's, and returns the source's digest. */
export function copyTable(source: MoveSide, target: MoveSide, table: MoveTable): TableDigest {
  target.run(`DELETE FROM ${quoted(table.name)}`);
  const digester = new TableDigester(table);
  for (const rows of pages(source, table)) {
    for (const row of rows) digester.add(row);
    insertRows(target, table, rows);
  }
  return digester.result();
}

/** The digest of `table` as `side` holds it now. */
export function digestTable(side: MoveSide, table: MoveTable): TableDigest {
  const digester = new TableDigester(table);
  for (const rows of pages(side, table)) for (const row of rows) digester.add(row);
  return digester.result();
}
