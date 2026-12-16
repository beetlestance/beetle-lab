import { byteLength, jsonArrayLength, jsonNumber, jsonText, jsonType, jsonValid, globMatch } from './dialect.js';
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

type Rewrite = (args: string[], raw: Token[][], context: { numeric: boolean }) => string;

const rewrites: Record<string, Rewrite> = {
  JSON_EXTRACT: (args, raw, context) =>
    (context.numeric ? jsonNumber : jsonText)(args[0]!, literalPath(raw[1])),
  JSON_TYPE: (args, raw) => jsonType(args[0]!, raw[1] ? literalPath(raw[1]) : '$'),
  JSON_ARRAY_LENGTH: (args, raw) => jsonArrayLength(args[0]!, raw[1] ? literalPath(raw[1]) : '$'),
  JSON_VALID: (args) => jsonValid(args[0]!),
  TYPEOF: (args, raw) => typeOfArgument(args[0]!, raw[0]!),
  CHAR: (args) => `chr(${args.join(',')})`,
  IFNULL: (args) => `coalesce(${args.join(',')})`,
  TOTAL: (args) => `coalesce(sum(${args[0]}),0)`,
  MAX: (args) => (args.length > 1 ? `GREATEST(${args.join(',')})` : `max(${args[0]})`),
  MIN: (args) => (args.length > 1 ? `LEAST(${args.join(',')})` : `min(${args[0]})`),
  LENGTH: (args, raw) => blobLength(raw[0]!) ?? `length(${args[0]})`,
};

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
  return byteLength(translateTokens(inner.slice(0, as)));
}

/** `CAST(x AS INTEGER|REAL|BLOB)` with Postgres type names. */
function castCall(raw: Token[]): string {
  const as = raw.findLastIndex((token) => isWord(token, 'AS'));
  if (as < 0) throw new Error('CAST without AS');
  const type = raw[significant(raw, as + 1)]!.text.toUpperCase();
  const mapped = { INTEGER: 'bigint', INT: 'bigint', REAL: 'double precision', TEXT: 'text', BLOB: 'bytea', NUMERIC: 'numeric' }[type];
  if (!mapped) throw new Error(`Unsupported CAST type: ${type}`);
  const value = translateTokens(raw.slice(0, as));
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
  out.push(word(globMatch(joined(operand), pattern.text.slice(1, -1).replaceAll("''", "'"), negated)));
  return significant(tokens, at + 1);
}

/** Rewrites every function call in `tokens`; the result is SQL text with parameter markers. */
export function translateTokens(tokens: readonly Token[], enclosing = ''): string {
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (isWord(token, 'GLOB')) {
      i = glob(out, tokens, i);
      continue;
    }
    const open = significant(tokens, i + 1);
    const name = token.kind === 'word' ? token.text.toUpperCase() : '';
    if (!name || tokens[open]?.text !== '(' || tokens[open]?.kind !== 'punct') {
      out.push(token);
      continue;
    }
    if (REFUSED.has(name)) throw new Error(`SQLite function has no Postgres translation: ${name}`);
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
  const args = raw.map((arg) => translateTokens(arg, name));
  const rewrite = rewrites[name];
  if (rewrite) return rewrite(args, raw, { numeric: numericContext(tokens, at, end, enclosing) });
  return `${tokens[at]!.text}(${args.join(',')})`;
}
