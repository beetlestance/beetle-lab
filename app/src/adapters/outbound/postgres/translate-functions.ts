import {
  byteLength,
  jsonArrayLength,
  jsonNumber,
  jsonText,
  jsonType,
  jsonValid,
  jsonValue,
  globMatch,
} from './dialect.js';
import { argumentsOf, closing, isWord, joined, significant } from './sql-tokens.js';
import type { Token } from './sql-tokens.js';

/**
 * Function-level rewrites of the runtime translator: SQLite scalar functions the adapter's
 * queries call, as the `dialect.ts` expressions the baseline uses. Arguments are rewritten first,
 * so nesting works. A function with no rewrite passes through unchanged when Postgres has it.
 */
const NUMERIC_CONTEXT = new Set(['SUM', 'TOTAL', 'AVG']);
const ARITHMETIC = new Set(['+', '-', '*', '/', '%']);
const COMPARISON = new Set(['=', '==', '<>', '!=', '<', '>', '<=', '>=']);
const REFUSED = new Set(['HISTORY_SEARCH_TERMS', 'GROUP_CONCAT', 'JSON_GROUP_ARRAY', 'JSON_GROUP_OBJECT', 'PRINTF']);

/** A SQLite JSON path argument: a plain string literal, as the adapter writes them. */
function literalPath(arg: readonly Token[] | undefined): string {
  const parts = (arg ?? []).filter((token) => token.kind !== 'space');
  if (parts.length !== 1 || parts[0]!.kind !== 'string') throw new Error('JSON path must be a literal');
  return parts[0]!.text.slice(1, -1).replaceAll("''", "'");
}

function word(text: string): Token {
  return { kind: 'word', text };
}

/** `typeof(x)` for a column or expression, by its Postgres type. */
function typeOf(expression: string): string {
  return (
    `(CASE WHEN (${expression}) IS NULL THEN 'null' ELSE (CASE pg_typeof(${expression})::text ` +
    `WHEN 'bigint' THEN 'integer' WHEN 'integer' THEN 'integer' WHEN 'smallint' THEN 'integer' ` +
    `WHEN 'bytea' THEN 'blob' WHEN 'double precision' THEN 'real' WHEN 'numeric' THEN 'real' ELSE 'text' END) END)`
  );
}

/** True when the call at `[start, end]` sits where SQLite would use its value as a number. */
function numericContext(tokens: readonly Token[], start: number, end: number, enclosing: string): boolean {
  if (NUMERIC_CONTEXT.has(enclosing)) return true;
  const before = tokens[significant(tokens, start - 1, -1)];
  const after = tokens[significant(tokens, end + 1)];
  if (before?.kind === 'punct' && ARITHMETIC.has(before.text)) return true;
  if (after?.kind === 'punct' && ARITHMETIC.has(after.text)) return true;
  const compared = (op: Token | undefined, other: Token | undefined) =>
    op?.kind === 'punct' && COMPARISON.has(op.text) && other?.kind === 'number';
  return (
    compared(after, tokens[significant(tokens, significant(tokens, end + 1) + 1)]) ||
    compared(before, tokens[significant(tokens, significant(tokens, start - 1, -1) - 1, -1)])
  );
}

const CLAUSES = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'ORDER',
  'GROUP',
  'HAVING',
  'ON',
  'SET',
  'VALUES',
  'WHEN',
  'THEN',
  'ELSE',
  'RETURNING',
]);

/** +1 for `(`, -1 for `)`, else 0. */
function depthChange(token: Token): number {
  if (token.kind !== 'punct') return 0;
  return token.text === '(' ? 1 : token.text === ')' ? -1 : 0;
}

/** The clause keyword governing `start` at its own depth, or undefined when it opens a group first. */
function enclosingClause(tokens: readonly Token[], start: number): Token | undefined {
  let depth = 0;
  for (let i = start - 1; i >= 0; i--) {
    const token = tokens[i]!;
    depth -= depthChange(token);
    if (depth < 0) return undefined;
    if (depth === 0 && token.kind === 'word' && CLAUSES.has(token.text.toUpperCase())) return token;
  }
  return undefined;
}

/** True when the call starting at `start` is an item of a SELECT list (at the same depth). */
function selectItem(tokens: readonly Token[], start: number): boolean {
  const before = tokens[significant(tokens, start - 1, -1)];
  if (!(isWord(before, 'SELECT') || isWord(before, 'DISTINCT') || before?.text === ',')) return false;
  return isWord(enclosingClause(tokens, start), 'SELECT');
}

type Context = 'select' | 'numeric' | 'text';
type Rewrite = (args: string[], raw: Token[][], context: Context) => string;

/**
 * SQLite's `json_extract` is dynamically typed; Postgres needs one type per expression. A SELECT
 * item stays `json`, which the helper reads back as SQLite does (numbers, text, 0/1, minified
 * containers); a value used as a number is `numeric`; anything else compares as text.
 */
function jsonExtract(args: string[], raw: Token[][], context: Context): string {
  const path = literalPath(raw[1]);
  if (context === 'select') return jsonValue(args[0]!, path);
  return (context === 'numeric' ? jsonNumber : jsonText)(args[0]!, path);
}

const BOOLEAN_OPERATORS = new Set(['=', '==', '<>', '!=', '<', '>', '<=', '>=']);
const BOOLEAN_WORDS = new Set(['AND', 'OR', 'NOT', 'IS', 'IN', 'LIKE', 'BETWEEN', 'EXISTS', 'GLOB']);

/** The tokens of `raw` outside any parentheses. */
function topLevel(raw: readonly Token[]): Token[] {
  let depth = 0;
  return raw.filter((token) => {
    depth += depthChange(token);
    return depth === 0 && token.kind !== 'space';
  });
}

function booleanToken(token: Token): boolean {
  if (token.kind === 'punct') return BOOLEAN_OPERATORS.has(token.text);
  return token.kind === 'word' && BOOLEAN_WORDS.has(token.text.toUpperCase());
}

/** True when an aggregate's argument is a comparison: SQLite sums its 0/1, Postgres needs an int. */
function booleanArgument(raw: readonly Token[] | undefined): boolean {
  return topLevel(raw ?? []).some(booleanToken);
}

/** `name(x)` for an aggregate, with a comparison argument counted as 0/1. */
function aggregate(name: string, args: string[], raw: Token[][]): string {
  return booleanArgument(raw[0]) ? `${name}((${args[0]})::int)` : `${name}(${args.join(',')})`;
}

const rewrites: Record<string, Rewrite> = {
  SUM: (args, raw) => aggregate('sum', args, raw),
  AVG: (args, raw) => aggregate('avg', args, raw),
  JSON_EXTRACT: jsonExtract,
  JSON_TYPE: (args, raw) => jsonType(args[0]!, raw[1] ? literalPath(raw[1]) : '$'),
  JSON_ARRAY_LENGTH: (args, raw) => jsonArrayLength(args[0]!, raw[1] ? literalPath(raw[1]) : '$'),
  JSON_VALID: (args) => jsonValid(args[0]!),
  JSON_ARRAY: (args) => jsonArray(args),
  TYPEOF: (args, raw) => typeOfArgument(args[0]!, raw[0]!),
  CHAR: (args) => `chr(${args.join(',')})`,
  STRFTIME: (args, raw) => strftime(args, raw),
  UNIXEPOCH: (args) => `floor(extract(epoch FROM (${args[0]})::timestamp))::bigint`,
  IFNULL: (args) => `coalesce(${args.join(',')})`,
  TOTAL: (args, raw) => `coalesce(${aggregate('sum', args, raw)},0)`,
  MAX: (args, raw) => (args.length > 1 ? `GREATEST(${args.join(',')})` : aggregate('max', args, raw)),
  MIN: (args, raw) => (args.length > 1 ? `LEAST(${args.join(',')})` : aggregate('min', args, raw)),
  LENGTH: (args, raw) => blobLength(raw[0]!) ?? `length(${args[0]})`,
};

/**
 * SQLite's `json_array(…)` text: no spaces, `null` for NULL (plan P7). Postgres's own
 * `json_array` and `json_build_array` write `", "`, so a comparison with a binding the adapter
 * encoded would never match.
 */
function jsonArray(args: string[]): string {
  if (!args.length) return `'[]'`;
  return `('[' || concat_ws(',',${args.map((arg) => `coalesce(to_json(${arg})::text,'null')`).join(',')}) || ']')`;
}

/** The one strftime format the adapter uses: a time's canonical UTC text, or NULL when it is not a time. */
function strftime(args: string[], raw: Token[][]): string {
  if (literalPath(raw[0]) !== '%Y-%m-%dT%H:%M:%fZ' || args.length !== 2) throw new Error('Unsupported strftime format');
  const value = args[1]!;
  return `(CASE WHEN pg_input_is_valid(${value},'timestamp') THEN to_char((${value})::timestamp,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)`;
}

/** `typeof(json_extract(d, p))` reads the JSON type; any other `typeof` the column type. */
function typeOfArgument(rewritten: string, raw: Token[]): string {
  const at = significant(raw, 0);
  if (isWord(raw[at], 'JSON_EXTRACT')) {
    const open = significant(raw, at + 1);
    const inner = argumentsOf(raw, open);
    const type = jsonType(translateTokens(inner[0]!), literalPath(inner[1]));
    return `(CASE ${type} WHEN 'true' THEN 'integer' WHEN 'false' THEN 'integer' WHEN 'array' THEN 'text' WHEN 'object' THEN 'text' ELSE ${type} END)`;
  }
  return typeOf(rewritten);
}

/** `length(CAST(x AS BLOB))`: the UTF-8 byte length. */
function blobLength(raw: Token[]): string | undefined {
  const at = significant(raw, 0);
  if (!isWord(raw[at], 'CAST')) return undefined;
  const open = significant(raw, at + 1);
  const end = closing(raw, open);
  const inner = raw.slice(open + 1, end);
  const as = inner.findLastIndex((token) => isWord(token, 'AS'));
  if (as < 0 || !isWord(inner[significant(inner, as + 1)], 'BLOB')) return undefined;
  return byteLength(translateTokens(inner.slice(0, as)).trim());
}

/** `CAST(x AS INTEGER|REAL|BLOB)` with Postgres type names. */
function castCall(raw: Token[]): string {
  const as = raw.findLastIndex((token) => isWord(token, 'AS'));
  if (as < 0) throw new Error('CAST without AS');
  const type = raw[significant(raw, as + 1)]!.text.toUpperCase();
  const mapped = {
    INTEGER: 'bigint',
    INT: 'bigint',
    REAL: 'double precision',
    TEXT: 'text',
    BLOB: 'bytea',
    NUMERIC: 'numeric',
  }[type];
  if (!mapped) throw new Error(`Unsupported CAST type: ${type}`);
  const value = translateTokens(raw.slice(0, as)).trim();
  return type === 'BLOB' ? `convert_to(${value},'UTF8')` : `CAST(${value} AS ${mapped})`;
}

/** `x GLOB 'pattern'` and `x NOT GLOB 'pattern'` for a literal pattern; `out` holds x. */
function glob(out: Token[], tokens: readonly Token[], at: number): number {
  const pattern = tokens[significant(tokens, at + 1)];
  if (pattern?.kind !== 'string') throw new Error('GLOB pattern must be a literal');
  let left = significant(out, out.length - 1, -1);
  const negated = isWord(out[left], 'NOT');
  if (negated) left = significant(out, left - 1, -1);
  // A qualified column (`p.digest`) is one operand.
  while (out[left - 1]?.text === '.' && out[left - 2]?.kind === 'word') left -= 2;
  const operand = out.splice(left).filter((token) => !isWord(token, 'NOT'));
  out.push(word(globMatch(joined(operand).trim(), pattern.text.slice(1, -1).replaceAll("''", "'"), negated)));
  return significant(tokens, at + 1);
}

/** The name of the function `tokens[at]` calls, or '' when it is not a call. */
function calledName(tokens: readonly Token[], at: number, open: number): string {
  const token = tokens[at]!;
  const paren = tokens[open];
  if (token.kind !== 'word' || paren?.kind !== 'punct' || paren.text !== '(') return '';
  const name = token.text.toUpperCase();
  if (REFUSED.has(name)) throw new Error(`SQLite function has no Postgres translation: ${name}`);
  return name;
}

/** Rewrites every function call in `tokens`; the result is SQL text with parameter markers. */
export function translateTokens(tokens: readonly Token[], enclosing = ''): string {
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (isWord(tokens[i], 'GLOB')) {
      i = glob(out, tokens, i);
      continue;
    }
    const open = significant(tokens, i + 1);
    if (!calledName(tokens, i, open)) {
      out.push(tokens[i]!);
      continue;
    }
    const end = closing(tokens, open);
    out.push(word(call(tokens, i, open, end, enclosing)));
    i = end;
  }
  return joined(out);
}

function call(tokens: readonly Token[], at: number, open: number, end: number, enclosing: string): string {
  const name = tokens[at]!.text.toUpperCase();
  if (name === 'CAST') return castCall(tokens.slice(open + 1, end));
  const raw = argumentsOf(tokens, open);
  const args = raw.map((arg) => translateTokens(arg, name).trim());
  const rewrite = rewrites[name];
  // Keywords such as WHERE or IN keep their spacing before the parenthesis.
  if (!rewrite) return `${joined(tokens.slice(at, open))}(${args.join(',')})`;
  const context = numericContext(tokens, at, end, enclosing) ? 'numeric' : selectItem(tokens, at) ? 'select' : 'text';
  return rewrite(args, raw, context);
}
