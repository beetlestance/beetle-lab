import { isWord, significant } from './sql-tokens.js';
import type { Token } from './sql-tokens.js';

/**
 * Placeholders of a translated statement. SQLite binds untyped values; Postgres must know each
 * parameter's type when the statement is parsed. A parameter whose type Postgres infers from its
 * neighbour (`col = ?`, `VALUES(?,…)`, `IN (?,…)`, `LIMIT ?`) is sent untyped. Any other one is
 * cast from the bound JavaScript value, and a NULL is written inline, so `? IS NULL` and
 * `coalesce(?, x)` keep SQLite's meaning.
 */
export const PARAM_SENTINEL = '\u0000';
const SENTINEL = /\u0000(\d+)\u0000/g;
const COMPARISON = new Set(['=', '==', '<>', '!=', '<', '>', '<=', '>=']);
const INFERRING_WORDS = new Set(['LIMIT', 'OFFSET', 'LIKE', 'IS', 'NOT', 'FROM']);
const LIST_OPENERS = new Set(['IN', 'VALUES']);

export function paramMarker(index: number): string {
  return `${PARAM_SENTINEL}${index}${PARAM_SENTINEL}`;
}

function neighbourInfers(token: Token | undefined): boolean {
  if (!token) return false;
  if (token.kind === 'punct') return COMPARISON.has(token.text);
  return token.kind === 'word' && INFERRING_WORDS.has(token.text.toUpperCase());
}

/** For each `?` in order: true when Postgres infers its type from the statement around it. */
export function inferredParams(tokens: readonly Token[]): boolean[] {
  const openers: string[] = [];
  const inferred: boolean[] = [];
  tokens.forEach((token, index) => {
    if (token.kind === 'punct' && token.text === '(') {
      const before = tokens[significant(tokens, index - 1, -1)];
      openers.push(before?.kind === 'word' ? before.text.toUpperCase() : '');
    } else if (token.kind === 'punct' && token.text === ')') openers.pop();
    if (token.kind !== 'param') return;
    const before = tokens[significant(tokens, index - 1, -1)];
    const after = tokens[significant(tokens, index + 1)];
    const listed =
      LIST_OPENERS.has(openers.at(-1) ?? '') &&
      (before?.text === '(' || before?.text === ',') &&
      (after?.text === ',' || after?.text === ')');
    const afterValue = after?.kind === 'punct' && COMPARISON.has(after.text);
    inferred.push(listed || neighbourInfers(before) || afterValue || isWord(before, 'BETWEEN'));
  });
  return inferred;
}

/** A value as the helper binds it: integers and blobs keep their type, everything else as text. */
export type BoundValue = string | number | bigint | Uint8Array;

function cast(value: unknown): string {
  if (typeof value === 'number') return Number.isInteger(value) ? '::bigint' : '::double precision';
  if (typeof value === 'bigint') return '::bigint';
  if (typeof value === 'string') return '::text';
  if (ArrayBuffer.isView(value)) return '::bytea';
  throw new Error('Unsupported SQL parameter');
}

function bound(value: unknown): BoundValue {
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string') return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new Error('Unsupported SQL parameter');
}

/**
 * The final statement text and values for one call: NULLs inline, the other values numbered
 * `$1…` in placeholder order, each cast unless inferred. A placeholder may appear more than once
 * after translation (a helper repeats its argument); every copy names the same value.
 */
export function renderParams(
  text: string,
  inferred: readonly boolean[],
  values: readonly unknown[],
): { text: string; values: BoundValue[] } {
  if (values.length !== inferred.length) throw new Error('SQL parameter count mismatch');
  const numbers: number[] = [];
  const out: BoundValue[] = [];
  values.forEach((value, index) => {
    if (value === null || value === undefined) return;
    out.push(bound(value));
    numbers[index] = out.length;
  });
  const rendered = text.replace(SENTINEL, (_match, digits: string) => {
    const index = Number(digits);
    const value = values[index];
    if (value === null || value === undefined) return 'NULL';
    return `$${numbers[index]}${inferred[index] ? '' : cast(value)}`;
  });
  return { text: rendered, values: out };
}
