import type { DatabaseSync } from 'node:sqlite';
import { columnType } from '../../../src/adapters/outbound/postgres/dialect.js';

/**
 * The dialect-neutral description of a table that dialect-equivalence.test.ts compares: what a
 * query or a write can observe of the schema, not how each engine spells it.
 */
export interface ColumnShape { name: string; type: string; notNull: boolean; default: string | null }
export interface ForeignKeyShape { columns: string[]; table: string; references: string[]; deferred: boolean }
export interface IndexShape { name: string; columns: string[]; unique: boolean; where: string | null }
export interface TriggerShape { name: string; timing: string; event: string; columns: string[] }
export interface TableShape {
  columns: ColumnShape[];
  primaryKey: string[];
  unique: string[][];
  foreignKeys: ForeignKeyShape[];
  indexes: IndexShape[];
  triggers: TriggerShape[];
}
export type SchemaShape = Record<string, TableShape>;

/**
 * Strips casts, quotes' spacing and brackets so `state = ANY (ARRAY['a'::text])` reads as `statein'a'`
 * (and `<> ALL` as `notin`); SQLite `json_extract(c,'$.k')` is spelled as the Postgres `jsonText`.
 */
export function canonicalPredicate(text: string | null): string | null {
  if (text === null) return null;
  return text
    .replace(/json_extract\((\w+),\s*'\$\.(\w+)'\)/gi, "$1::json #>> '{$2}'::text[]")
    .replace(/=\s*ANY\s*\(\s*ARRAY\[([^\]]*)\]\s*\)/gi, ' IN $1')
    .replace(/<>\s*ALL\s*\(\s*ARRAY\[([^\]]*)\]\s*\)/gi, ' NOT IN $1')
    .replace(/::[a-z]+(?: [a-z]+)*/gi, '')
    .replace(/[\s()]/g, '')
    .toLowerCase();
}

/** A column default with its Postgres cast removed: `''::text` and `''` are the same default. */
export function canonicalDefault(text: string | null): string | null {
  return text === null ? null : text.replace(/::[a-z]+(?: [a-z]+)*$/i, '');
}

const sortUnique = (lists: string[][]) => lists.sort((a, b) => a.join(',').localeCompare(b.join(',')));
const byName = <T extends { name: string }>(items: T[]) => items.sort((a, b) => a.name.localeCompare(b.name));
const byKey = (items: ForeignKeyShape[]) =>
  items.sort((a, b) => `${a.table}:${a.columns.join(',')}`.localeCompare(`${b.table}:${b.columns.join(',')}`));

/** Sorts every list the same way on both sides. */
export function canonicalTable(table: TableShape): TableShape {
  return {
    columns: table.columns,
    primaryKey: table.primaryKey,
    unique: sortUnique(table.unique),
    foreignKeys: byKey(table.foreignKeys),
    indexes: byName(table.indexes),
    triggers: byName(table.triggers.map((t) => ({ ...t, columns: [...t.columns].sort() }))),
  };
}

type Row = Record<string, unknown>;
const text = (value: unknown) => String(value);

function sqliteColumns(db: DatabaseSync, table: string): { columns: ColumnShape[]; primaryKey: string[] } {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
  const primaryKey = rows.filter((r) => Number(r.pk) > 0).sort((a, b) => Number(a.pk) - Number(b.pk)).map((r) => text(r.name));
  // SQLite lets a non-INTEGER rowid PRIMARY KEY hold NULL; Postgres never does. Every
  // application key is written non-null, so key columns are compared as NOT NULL.
  const columns = rows.map((r) => ({
    name: text(r.name),
    type: columnType(text(r.type)),
    notNull: Number(r.notnull) === 1 || Number(r.pk) > 0,
    default: canonicalDefault(r.dflt_value === null ? null : text(r.dflt_value)),
  }));
  return { columns, primaryKey };
}

/** The key terms of a CREATE INDEX column list, split at top-level commas. */
function indexTerms(sql: string): string[] {
  const list = /\bON\s+\w+\s*\(([\s\S]*)\)/i.exec(sql.replace(/\sWHERE\s[\s\S]*$/i, ''))?.[1] ?? '';
  const terms: string[] = [];
  let depth = 0;
  let start = 0;
  [...list].forEach((char, at) => {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      terms.push(list.slice(start, at));
      start = at + 1;
    }
  });
  return [...terms, list.slice(start)].map((term) => term.trim());
}

/**
 * An expression key column (PRAGMA reports no name) as `canonicalIndexColumn` spells the
 * Postgres one: `json_extract(c,'$.k')` and `(c)::json #>> '{k}'::text[]` both read `c#>>'{k}'`.
 */
export function canonicalIndexColumn(column: string): string {
  return /^"?\w+"?( DESC)?$/.test(column) ? column.replaceAll('"', '') : `expr:${canonicalPredicate(column)}`;
}

function indexColumns(db: DatabaseSync, index: string): string[] {
  const rows = db.prepare(`PRAGMA index_xinfo(${index})`).all() as Row[];
  const sql = text(db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND name=?").get(index)?.sql ?? '');
  return rows
    .filter((r) => Number(r.key) === 1)
    .map((r, at) => {
      const name = r.name === null ? canonicalIndexColumn(indexTerms(sql)[at]!) : text(r.name);
      return `${name}${Number(r.desc) === 1 ? ' DESC' : ''}`;
    });
}

function sqliteIndexes(db: DatabaseSync, table: string): { unique: string[][]; indexes: IndexShape[] } {
  const list = db.prepare(`PRAGMA index_list(${table})`).all() as Row[];
  const unique = list.filter((r) => r.origin === 'u').map((r) => indexColumns(db, text(r.name)));
  const indexes = list
    .filter((r) => r.origin === 'c')
    .map((r) => {
      const sql = text(db.prepare('SELECT sql FROM sqlite_schema WHERE type=? AND name=?').get('index', text(r.name))?.sql);
      const where = Number(r.partial) === 1 ? (/\sWHERE\s([\s\S]*)$/i.exec(sql)?.[1] ?? null) : null;
      return { name: text(r.name), columns: indexColumns(db, text(r.name)), unique: Number(r.unique) === 1, where: canonicalPredicate(where) };
    });
  return { unique, indexes };
}

function sqliteForeignKeys(db: DatabaseSync, table: string, sql: string): ForeignKeyShape[] {
  const rows = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Row[];
  const ids = [...new Set(rows.map((r) => Number(r.id)))];
  // PRAGMA foreign_key_list does not report DEFERRABLE; the clause is read from the table SQL.
  const deferredClauses = [...sql.matchAll(/FOREIGN KEY\s*\(([^)]*)\)\s*REFERENCES\s+\w+\s*\([^)]*\)\s*DEFERRABLE INITIALLY DEFERRED/gi)]
    .map((m) => m[1]!.replace(/\s/g, ''));
  return ids.map((id) => {
    const parts = rows.filter((r) => Number(r.id) === id).sort((a, b) => Number(a.seq) - Number(b.seq));
    const columns = parts.map((r) => text(r.from));
    return {
      columns,
      table: text(parts[0]!.table),
      references: parts.map((r) => text(r.to)),
      deferred: deferredClauses.includes(columns.join(',')),
    };
  });
}

const TRIGGER_HEAD = /^CREATE\s+TRIGGER\s+(\w+)\s+(BEFORE|AFTER)\s+(INSERT|DELETE|UPDATE)(?:\s+OF\s+([\w\s,]+?))?\s+ON\s+(\w+)/i;

/** Every SQLite trigger on `table`, from its CREATE TRIGGER header. */
export function sqliteTriggers(db: DatabaseSync, table: string): TriggerShape[] {
  const rows = db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND tbl_name=?").all(table) as Row[];
  return rows.map((r) => {
    const m = TRIGGER_HEAD.exec(text(r.sql));
    if (!m) throw new Error(`Unparsed trigger: ${text(r.sql).slice(0, 80)}`);
    const columns = m[4] ? m[4].split(',').map((c) => c.trim()) : [];
    return { name: m[1]!, timing: m[2]!.toUpperCase(), event: m[3]!.toUpperCase(), columns };
  });
}

/** The normalised shape of `tables` in a SQLite database after the full migration chain. */
export function describeSqlite(db: DatabaseSync, tables: readonly string[]): SchemaShape {
  const shape: SchemaShape = {};
  for (const table of tables) {
    const sql = text(db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(table)?.sql);
    const { unique, indexes } = sqliteIndexes(db, table);
    shape[table] = canonicalTable({
      ...sqliteColumns(db, table),
      unique,
      foreignKeys: sqliteForeignKeys(db, table, sql),
      indexes,
      triggers: sqliteTriggers(db, table),
    });
  }
  return shape;
}
