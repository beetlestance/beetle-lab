import { quoted } from './sides.js';
import type { MoveSide } from './sides.js';
import type { MoveTable } from './tables.js';

/**
 * Identity high-water marks (plan P6). SQLite's AUTOINCREMENT keys and the Postgres identities
 * that stand for them are never reused, so a move carries the mark, not only the rows: the larger
 * of the recorded sequence and the largest key, on both ends.
 */
export interface IdentityMark {
  readonly table: string;
  readonly value: number;
}

function number(value: unknown): number {
  const out = Number(value ?? 0);
  if (!Number.isSafeInteger(out) || out < 0) throw new Error('Invalid identity mark');
  return out;
}

function mark(side: MoveSide, table: MoveTable, column: string): number {
  const largest = number(side.rows(`SELECT max(${quoted(column)}) AS n FROM ${quoted(table.name)}`)[0]?.n);
  const recorded =
    side.dialect === 'sqlite'
      ? side.rows('SELECT seq AS n FROM sqlite_sequence WHERE name=?', [table.name])[0]?.n
      : side.rows('SELECT pg_sequence_last_value(pg_get_serial_sequence($1::text,$2::text)) AS n', [
          table.name,
          column,
        ])[0]?.n;
  return Math.max(largest, number(recorded));
}

export function identityMarks(side: MoveSide, tables: readonly MoveTable[]): IdentityMark[] {
  return tables.flatMap((table) =>
    table.identity ? [{ table: table.name, value: mark(side, table, table.identity) }] : [],
  );
}

export function setIdentityMarks(side: MoveSide, tables: readonly MoveTable[], marks: readonly IdentityMark[]): void {
  for (const { table: name, value } of marks) {
    const column = tables.find((table) => table.name === name)?.identity;
    if (!column) throw new Error('Unknown identity table');
    if (side.dialect === 'sqlite') {
      side.run('DELETE FROM sqlite_sequence WHERE name=?', [name]);
      if (value > 0) side.run('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)', [name, value]);
    } else {
      const sql = 'SELECT setval(pg_get_serial_sequence($1::text,$2::text), $3::bigint, $4::boolean)';
      side.rows(sql, [name, column, Math.max(value, 1), value > 0 ? 'true' : 'false']);
    }
  }
}

export const sameMarks = (a: readonly IdentityMark[], b: readonly IdentityMark[]) =>
  JSON.stringify(a) === JSON.stringify(b);
