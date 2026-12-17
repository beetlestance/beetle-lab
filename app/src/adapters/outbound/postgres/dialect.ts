/**
 * SQLite-to-PostgreSQL translation helpers for the metadata adapter (plan P4–P5). Every function
 * is pure: it builds or rewrites SQL text, or converts one value, and never opens a connection.
 * SQLite behaviour is untouched; the SQLite modules do not import this file.
 *
 * The rules, and what they cannot express, are listed in `postgres/CONTEXT.md`.
 */
import type { GuardName } from '../sqlite/guard-state/index.js';

/**
 * The SQLSTATE a baseline trigger raises in place of SQLite's `RAISE(ABORT, message)`
 * (`SQLITE_CONSTRAINT_TRIGGER`). It is class 23, so P5 maps it to `conflict` as `safeCode`
 * maps the SQLite code; CHECK, UNIQUE and FOREIGN KEY failures keep their own 23xxx codes.
 */
export const TRIGGER_ABORT_SQLSTATE = '23000';

type Scan = { readonly sql: string; at: number };

/** The index just past a quoted run that starts at `at` and ends with an unescaped `quote`. */
function skipQuoted(s: Scan, quote: string): number {
  let i = s.at + 1;
  while (i < s.sql.length) {
    if (s.sql[i] === quote) {
      if (s.sql[i + 1] !== quote) return i + 1;
      i += 2;
    } else i += 1;
  }
  throw new Error('Unterminated quoted SQL text');
}

/** The index just past a comment or dollar-quoted body at `at`, or `at` when none starts there. */
function skipOther(s: Scan): number {
  const rest = s.sql.slice(s.at);
  if (rest.startsWith('--')) {
    const end = s.sql.indexOf('\n', s.at);
    return end === -1 ? s.sql.length : end;
  }
  if (rest.startsWith('/*')) {
    const end = s.sql.indexOf('*/', s.at + 2);
    if (end === -1) throw new Error('Unterminated SQL comment');
    return end + 2;
  }
  const tag = /^\$[A-Za-z_]*\$/.exec(rest)?.[0];
  if (!tag) return s.at;
  const end = s.sql.indexOf(tag, s.at + tag.length);
  if (end === -1) throw new Error('Unterminated dollar-quoted SQL text');
  return end + tag.length;
}

/**
 * Rewrites SQLite's positional `?` placeholders as `$1`, `$2`, … in order, leaving string
 * literals, quoted identifiers, comments and dollar-quoted bodies alone. Numbered (`?NNN`) and
 * named (`:name`, `@name`) SQLite parameters are refused: the adapter binds positionally.
 */
export function numberPlaceholders(sql: string): { sql: string; count: number } {
  const s: Scan = { sql, at: 0 };
  let out = '';
  let count = 0;
  while (s.at < sql.length) {
    const c = sql[s.at]!;
    const end = c === "'" || c === '"' ? skipQuoted(s, c) : skipOther(s);
    if (end !== s.at) {
      out += sql.slice(s.at, end);
      s.at = end;
      continue;
    }
    refuseOtherParameters(s);
    if (c === '?') count += 1;
    out += c === '?' ? `$${count}` : c;
    s.at += 1;
  }
  return { sql: out, count };
}

/** Refuses SQLite's numbered (`?1`) and named (`:a`, `@a`) parameters at `at`; `::type` casts pass. */
function refuseOtherParameters(s: Scan): void {
  const c = s.sql[s.at];
  const next = s.sql[s.at + 1] ?? '';
  if (c === '?' && /[0-9]/.test(next)) throw new Error('Numbered SQLite parameters are not supported');
  if ((c === ':' || c === '@') && /[A-Za-z_]/.test(next) && s.sql[s.at - 1] !== ':') {
    throw new Error('Named SQLite parameters are not supported');
  }
}

/**
 * A SQLite JSON path (`$`, `$.a.b`, `$.list[0]`) as a Postgres text-array path literal
 * (`'{}'`, `'{a,b}'`, `'{list,0}'`) for `#>` and `#>>`. Keys are restricted to `[A-Za-z0-9_]`.
 */
export function jsonPath(path: string): string {
  if (!/^\$(\.[A-Za-z_][A-Za-z0-9_]*|\[[0-9]+\])*$/.test(path)) throw new Error(`Unsupported JSON path: ${path}`);
  const parts = [...path.slice(1).matchAll(/\.([A-Za-z0-9_]+)|\[([0-9]+)\]/g)].map((m) => m[1] ?? m[2]);
  return `'{${parts.join(',')}}'`;
}

/**
 * The value at `path` as `json`, or NULL when absent: SQLite `json_extract` for a container.
 * `json`, not `jsonb`, keeps the number text as written (`1.0` stays real, `1e3` is not `1000`).
 */
export function jsonValue(document: string, path: string): string {
  return `((${document})::json #> ${jsonPath(path)})`;
}

/** The scalar at `path` as text, or NULL: SQLite `json_extract` for a string (and `->>`). */
export function jsonText(document: string, path: string): string {
  return `((${document})::json #>> ${jsonPath(path)})`;
}

/**
 * SQLite `json_type(document, path)`: 'null', 'true', 'false', 'integer', 'real', 'text',
 * 'array' or 'object', and NULL when the path is absent.
 */
export function jsonType(document: string, path: string): string {
  const value = jsonValue(document, path);
  const text = jsonText(document, path);
  return (
    `(CASE json_typeof(${value}) WHEN 'string' THEN 'text' WHEN 'boolean' THEN ${text} ` +
    `WHEN 'number' THEN CASE WHEN ${text} ~ '^-?[0-9]+$' THEN 'integer' ELSE 'real' END ` +
    `ELSE json_typeof(${value}) END)`
  );
}

/**
 * The value at `path` as `numeric`, as SQLite's `json_extract` yields it to arithmetic: a number,
 * or 1 and 0 for `true` and `false`; NULL when absent or anything else (never a cast error).
 */
export function jsonNumber(document: string, path: string): string {
  const value = jsonValue(document, path);
  const text = jsonText(document, path);
  return `(CASE json_typeof(${value}) WHEN 'number' THEN (${text})::numeric WHEN 'boolean' THEN (${text}='true')::int END)`;
}

/**
 * The SQLite idiom `typeof(json_extract(d,p)) IN ('integer','real') AND json_extract(d,p)=CAST(json_extract(d,p) AS INTEGER)`:
 * true when the value at `path` is a whole number, whether written `5` or `5.0`.
 */
export function jsonIsWholeNumber(document: string, path: string): string {
  const n = jsonNumber(document, path);
  return `(${n} IS NOT NULL AND ${n}=trunc(${n}))`;
}

/** SQLite `json_array_length(document, path)`: 0 for a non-array, NULL when absent. */
export function jsonArrayLength(document: string, path: string): string {
  const value = jsonValue(document, path);
  return `(CASE WHEN ${value} IS NULL THEN NULL WHEN json_typeof(${value})='array' THEN json_array_length(${value}) ELSE 0 END)`;
}

/** SQLite one-argument `json_valid(text)` (RFC 8259 text) without raising on invalid input. */
export function jsonValid(text: string): string {
  return `pg_input_is_valid(${text},'json')`;
}

/** SQLite `length(CAST(text AS BLOB))`: the UTF-8 byte length. */
export function byteLength(text: string): string {
  return `octet_length(${text})`;
}

/** SQLite `a IS b` and `a IS NOT b` for scalar values. */
export function isSame(a: string, b: string): string {
  return `(${a} IS NOT DISTINCT FROM ${b})`;
}
export function isNotSame(a: string, b: string): string {
  return `(${a} IS DISTINCT FROM ${b})`;
}

const REGEX_SPECIAL = /[.+(){}|\\$^]/;

/** One SQLite GLOB character class (`[...]`, `[^...]`) starting at `at`, as a regex class. */
function globClass(glob: string, at: number): { text: string; end: number } {
  const close = glob.indexOf(']', at + 2);
  if (close === -1) throw new Error(`Unterminated GLOB class: ${glob}`);
  const body = glob.slice(at + 1, close);
  if (body.includes('\\') || body.includes('[')) throw new Error(`Unsupported GLOB class: ${glob}`);
  return { text: `[${body}]`, end: close + 1 };
}

/** A case-sensitive SQLite GLOB pattern as an anchored POSIX regular expression. */
export function globRegex(glob: string): string {
  let out = '^';
  for (let i = 0; i < glob.length;) {
    const c = glob[i]!;
    if (c === '[') {
      const part = globClass(glob, i);
      out += part.text;
      i = part.end;
      continue;
    }
    if (c === '*') out += '.*';
    else if (c === '?') out += '.';
    else out += REGEX_SPECIAL.test(c) ? `\\${c}` : c;
    i += 1;
  }
  return `${out}$`;
}

/** `expr GLOB 'pattern'` (or `NOT GLOB` when `negated`) as a Postgres regex match. */
export function globMatch(expr: string, glob: string, negated = false): string {
  return `(${expr} ${negated ? '!~' : '~'} ${quoteText(globRegex(glob))})`;
}

/** A SQL string literal. */
export function quoteText(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/** Splits a trailing `RETURNING …` clause (outside quotes) from a statement without its final `;`. */
function splitReturning(sql: string): { head: string; returning: string } {
  const body = sql.trim().replace(/;$/, '').trimEnd();
  const match = /\sRETURNING\s[^'"]*$/i.exec(body);
  return match
    ? { head: body.slice(0, match.index), returning: body.slice(match.index) }
    : { head: body, returning: '' };
}

/**
 * `INSERT OR IGNORE INTO …` as `INSERT INTO … ON CONFLICT DO NOTHING`. Postgres ignores only
 * unique and exclusion conflicts; SQLite's OR IGNORE also skips NOT NULL and CHECK failures,
 * which Postgres raises. Callers that rely on that must check first.
 */
export function insertOrIgnore(sql: string): string {
  const { head, returning } = splitReturning(sql);
  const match = /^\s*INSERT\s+OR\s+IGNORE\s+INTO\s/i.exec(head);
  if (!match) throw new Error('Not an INSERT OR IGNORE statement');
  return `INSERT INTO ${head.slice(match[0].length)} ON CONFLICT DO NOTHING${returning}`;
}

/** An identifier list for generated SQL; refuses anything but plain lower-case names. */
function identifiers(names: readonly string[]): string {
  if (names.length === 0 || names.some((name) => !/^[a-z_][a-z0-9_]*$/.test(name))) {
    throw new Error('Invalid SQL identifier');
  }
  return names.join(',');
}

/**
 * A dialect-neutral upsert with `?` placeholders, valid in both SQLite (3.24+) and Postgres
 * after `numberPlaceholders`: `INSERT … ON CONFLICT(keys) DO UPDATE SET c=excluded.c`, or
 * `DO NOTHING` when there is nothing to update.
 */
export function upsert(table: string, columns: readonly string[], keys: readonly string[], update: readonly string[]) {
  const values = columns.map(() => '?').join(',');
  const action = update.length
    ? `DO UPDATE SET ${update.map((column) => `${identifiers([column])}=excluded.${column}`).join(',')}`
    : 'DO NOTHING';
  return `INSERT INTO ${identifiers([table])}(${identifiers(columns)}) VALUES(${values}) ON CONFLICT(${identifiers(keys)}) ${action}`;
}

/**
 * Adds `RETURNING columns` to an INSERT, UPDATE or DELETE: the Postgres replacement for
 * `lastInsertRowid` (`execution-order.ts` reads the generated `queue_order`).
 */
export function withReturning(sql: string, columns: readonly string[]): string {
  const { head, returning } = splitReturning(sql);
  if (returning) throw new Error('Statement already has RETURNING');
  return `${head} RETURNING ${identifiers(columns)}`;
}

/** SQLite `X'hex'` blob literals as Postgres `'\x…'::bytea` literals. */
export function byteaLiteral(hex: string): string {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) throw new Error('Invalid hex blob literal');
  return `'\\x${hex.toLowerCase()}'::bytea`;
}

/** A bound blob, as `pg` sends `bytea`: a Buffer over the same bytes, not a copy. */
export function byteaParameter(value: NodeJS.ArrayBufferView): Buffer {
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

/** A `bytea` column value as `node:sqlite` returns a BLOB: a plain, non-shared Uint8Array copy. */
export function byteaValue(value: unknown): Uint8Array<ArrayBuffer> {
  if (!(value instanceof Uint8Array)) throw new Error('Expected a bytea value');
  return new Uint8Array(value);
}

/**
 * The Postgres column type for a SQLite declared type. SQLite integers are 64-bit, so INTEGER is
 * `bigint`; flags such as `retired IN (0,1)` stay integers so the adapter's SQL is unchanged.
 */
export function columnType(declared: string): string {
  const type = declared.trim().toUpperCase();
  const mapped = { TEXT: 'text', INTEGER: 'bigint', BLOB: 'bytea', REAL: 'double precision' }[type];
  if (!mapped) throw new Error(`Unmapped SQLite column type: ${declared}`);
  return mapped;
}

/** The guard's frame flag as plpgsql reads it (P3 `GuardState`): NULL when clear. */
export function guardFlag(guard: GuardName): string {
  return `nullif(current_setting('beetle.${guard}', true), '')`;
}

/** Raises, steps or clears (with '') a guard for the current transaction only: `SET LOCAL`. */
export function setGuardSql(guard: GuardName): string {
  return `SELECT set_config('beetle.${guard}', $1, true)`;
}

/** As `setGuardSql`, with the frame's row key (`guardRowKey`) in `beetle.<guard>_row`: one round trip. */
export function setGuardFrameSql(guard: GuardName): string {
  return `SELECT set_config('beetle.${guard}', $1, true), set_config('beetle.${guard}_row', $2, true)`;
}

/** The open frame's row key as plpgsql reads it: NULL when the frame names no row. */
export function guardRow(guard: GuardName): string {
  return `nullif(current_setting('beetle.${guard}_row', true), '')`;
}

/**
 * True when the row a trigger sees is the one the open frame prepared: its key columns, joined as
 * `guardRowKey` joins them, equal the frame's key. NULL-safe: a frame without a key matches no row.
 */
export function guardRowIs(guard: GuardName, columns: readonly string[]): string {
  return `coalesce(${guardRow(guard)} = concat_ws(chr(31), ${columns.join(', ')}), false)`;
}
