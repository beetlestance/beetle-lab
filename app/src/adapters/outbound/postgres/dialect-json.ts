/**
 * More SQLite-to-PostgreSQL expression helpers, for the domain (c) baseline (plan P4c): the JSON
 * idioms of the output, export and settlement triggers. Pure like `dialect.ts`, whose rules they
 * follow; what they cannot express is listed under "Not faithful" in `postgres/CONTEXT.md`.
 */
import { jsonText, jsonValid, jsonValue } from './dialect.js';

/**
 * The value at `path` as a tagged text key, so two SQLite `json_extract` results compare as
 * SQLite compares them: numbers (and `true`/`false` as 1/0) by value, strings by text, a container
 * by its stored text (SQLite minifies it first), and JSON null or an absent path as NULL. Numbers
 * never equal strings.
 */
export function jsonKey(document: string, path: string): string {
  const value = jsonValue(document, path);
  const text = jsonText(document, path);
  return (
    `(CASE json_typeof(${value}) WHEN 'number' THEN 'n'||trim_scale((${text})::numeric)::text ` +
    `WHEN 'boolean' THEN CASE ${text} WHEN 'true' THEN 'n1' ELSE 'n0' END WHEN 'string' THEN 's'||${text} ` +
    `WHEN 'null' THEN NULL ELSE 'j'||${text} END)`
  );
}

/** SQLite `json_extract(a, p) IS json_extract(b, q)`. */
export function jsonSame(a: string, aPath: string, b: string, bPath: string): string {
  return `(${jsonKey(a, aPath)} IS NOT DISTINCT FROM ${jsonKey(b, bPath)})`;
}

/**
 * `json_each(document, path)` over an object, for a FROM clause (`key`, `value`): nothing when the
 * value is not an object, where SQLite would also visit array elements or the scalar itself.
 * Each caller also refuses a non-object, so the outcome is the same.
 */
export function jsonMembers(document: string, path = '$'): string {
  const value = jsonValue(document, path);
  return `json_each(CASE json_typeof(${value}) WHEN 'object' THEN ${value} ELSE '{}'::json END)`;
}

/**
 * `json_each(document, path) AS alias` over an array, for a FROM clause (`alias.value`): nothing
 * for a non-array, where SQLite would also visit an object's members or the scalar itself.
 */
export function jsonElements(document: string, path = '$', alias = 'elements'): string {
  const value = jsonValue(document, path);
  return `json_array_elements(CASE json_typeof(${value}) WHEN 'array' THEN ${value} ELSE '[]'::json END) AS ${alias}(value)`;
}

/** The text, or NULL when it is not valid JSON: lets a CHECK read a document another CHECK validates. */
export function validJsonOrNull(text: string): string {
  return `(CASE WHEN ${jsonValid(text)} THEN ${text} END)`;
}

/**
 * The SQLite idiom `CASE WHEN length(CAST(x AS BLOB)) NOT BETWEEN 1 AND max THEN 0 WHEN json_valid(x)!=1
 * THEN 0 ELSE NOT EXISTS(SELECT 1 FROM json_tree(x) WHERE key IS NOT NULL GROUP BY parent,key HAVING count(*)>1) END`:
 * bounded, valid JSON with no duplicate key in any object. `beetle_json_keys_unique` (created by
 * `baseline/outputs.ts`) parses the text itself, after checking it is valid JSON.
 */
export function boundedUniqueJson(text: string, maxBytes: string): string {
  return (
    `(CASE WHEN ${text} IS NULL OR octet_length(${text}) NOT BETWEEN 1 AND (${maxBytes}) THEN false ` +
    `ELSE beetle_json_keys_unique(${text}) END)`
  );
}

/**
 * The byte length of SQLite `json_array(values…)` as `length(CAST(… AS BLOB))` reads it: no spaces,
 * strings escaped as JSON, NULL as `null`.
 */
export function jsonArrayBytes(values: readonly string[]): string {
  const items = values.map((value) => `coalesce(to_json(${value})::text,'null')`).join(`||','||`);
  return `octet_length('['||${items}||']')`;
}

/**
 * The portable half of `output_absence_digest(proof)`: the SHA-256 hex of the UTF-8 text when it
 * is at most 2,048 bytes, else NULL. The canonical-codec half stays in the application
 * (`admitAbsenceProof`, `admitExportAbsence` in `sqlite/output-absence/values.ts`).
 */
export function absenceDigest(text: string): string {
  return `(CASE WHEN octet_length(${text})<=2048 THEN encode(sha256(convert_to(${text},'UTF8')),'hex') END)`;
}

/** SQLite `COLLATE NOCASE`, which folds only ASCII letters. */
export function asciiLower(text: string): string {
  return `translate(${text},'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz')`;
}
