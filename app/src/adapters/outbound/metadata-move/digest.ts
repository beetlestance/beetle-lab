import { createHash } from 'node:crypto';
import type { SqlRow } from '../sqlite/connection.js';
import { MetadataMoveError, cell } from './sides.js';
import type { MoveValue } from './sides.js';
import type { MoveTable } from './tables.js';

/**
 * Per-table verification of a metadata move (plan P6, decision 044: row counts and per-table
 * digests). Each row is hashed over its columns in catalog order, with typed values (text,
 * integer, real), so a text '5' and an integer 5 differ; the table digest combines the row count
 * and the sum of row hashes modulo 2^256. The sum does not depend on page order, so SQLite's
 * binary text order and the database collation on Postgres give the same digest for the same rows.
 */
export interface TableDigest {
  readonly table: string;
  readonly rows: number;
  readonly digest: string;
}

const MODULUS = 1n << 256n;

function typed(value: MoveValue): unknown {
  if (value === null) return null;
  if (typeof value === 'string') return ['s', value];
  if (typeof value === 'bigint') return ['i', value.toString()];
  if (Number.isSafeInteger(value)) return ['i', String(value)];
  if (Number.isFinite(value)) return ['r', String(value)];
  throw new MetadataMoveError('value');
}

export class TableDigester {
  private rows = 0;
  private sum = 0n;

  constructor(private readonly table: MoveTable) {}

  add(row: SqlRow): void {
    const encoded = JSON.stringify(this.table.columns.map((column) => typed(cell(row, column.name))));
    const hash = createHash('sha256').update(encoded).digest('hex');
    this.sum = (this.sum + BigInt(`0x${hash}`)) % MODULUS;
    this.rows++;
  }

  result(): TableDigest {
    const digest = createHash('sha256')
      .update(`beetle.metadata.move.v1\u0000${this.table.name}\u0000${this.rows}\u0000${this.sum.toString(16)}`)
      .digest('hex');
    return Object.freeze({ table: this.table.name, rows: this.rows, digest });
  }
}

/** The tables whose count or digest differs, in order; empty when the two ends agree. */
export function mismatched(source: readonly TableDigest[], target: readonly TableDigest[]): string[] {
  const other = new Map(target.map((item) => [item.table, item]));
  const differs = source.filter((item) => {
    const copy = other.get(item.table);
    return !copy || copy.rows !== item.rows || copy.digest !== item.digest;
  });
  return [
    ...differs.map((item) => item.table),
    ...target.filter((item) => !source.some((s) => s.table === item.table)).map((item) => item.table),
  ];
}
