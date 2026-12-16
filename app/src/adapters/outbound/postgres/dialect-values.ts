/**
 * More SQLite-to-PostgreSQL expression helpers, added with domain (b) (plan P4b). Pure, like
 * `dialect.ts`, whose JSON helpers these build on; the rules are in `postgres/CONTEXT.md`.
 */
import { jsonPath, jsonText, jsonValue } from './dialect.js';

/**
 * SQLite `json_extract` compared with a text literal, where a number or boolean never equals
 * text: the string at `path`; for any other non-null JSON value a `chr(1)`-prefixed marker that
 * equals no literal (so `= 'x'` is false and `NOT IN (...)` true, as in SQLite); NULL when absent
 * or JSON null. Compare with a TEXT column through `jsonText`, which SQLite's affinity matches.
 */
export function jsonString(document: string, path: string): string {
  const value = jsonValue(document, path);
  return `(CASE json_typeof(${value}) WHEN 'string' THEN ${jsonText(document, path)} WHEN 'null' THEN NULL ELSE chr(1)||json_typeof(${value}) END)`;
}

/**
 * The value at `path` as `jsonb`, NULL when absent or JSON null: two SQLite `json_extract`
 * results compared with `=` or `IS` (use `IS NOT DISTINCT FROM`). `jsonb` equality ignores
 * object key order and whitespace, which SQLite's minified text keeps; numbers compare by value.
 */
export function jsonComparable(document: string, path: string): string {
  return `nullif(((${document})::jsonb #> ${jsonPath(path)}),'null'::jsonb)`;
}

/**
 * A FROM item over the elements of the array at `path` as `json`, named `alias` with column
 * `value`: SQLite `json_each(document, path)` over an array. Anything else yields no rows
 * (SQLite iterates an object's values or the one scalar).
 */
export function jsonElements(document: string, path: string, alias: string): string {
  const value = jsonValue(document, path);
  return `json_array_elements(CASE json_typeof(${value}) WHEN 'array' THEN ${value} ELSE '[]'::json END) AS ${alias}(value)`;
}

/**
 * SQLite `text IS strftime('%Y-%m-%dT%H:%M:%fZ', text)`: a valid UTC time written exactly in that
 * form, milliseconds included. Never raises on bad input.
 */
export function isCanonicalTimestamp(text: string): string {
  return (
    `(${text} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$' ` +
    `AND pg_input_is_valid(${text},'timestamp') ` +
    `AND to_char((CASE WHEN pg_input_is_valid(${text},'timestamp') THEN ${text} END)::timestamp,` +
    `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')=${text})`
  );
}

/** SQLite `a COLLATE NOCASE = b` for identifiers: ASCII case folding of both sides. */
export function equalsNoCase(a: string, b: string): string {
  return `(lower(${a})=lower(${b}))`;
}
