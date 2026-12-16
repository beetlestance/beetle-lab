import { translateTokens } from './translate-functions.js';
import { inferredParams, paramMarker, renderParams } from './translate-params.js';
import type { BoundValue } from './translate-params.js';
import { isWord, significant, tokenize } from './sql-tokens.js';
import type { Token } from './sql-tokens.js';

/**
 * The runtime translator (plan P5): the metadata adapter's SQLite statements as Postgres
 * statements, so the same modules run on both dialects behind `SqlConnection`. It handles the
 * constructs the adapter uses at run time; DDL stays per dialect (migrations for SQLite, the
 * baseline for Postgres). Anything it cannot translate throws, which the worker reports as
 * `unavailable`: a statement is never sent half-translated. The rules are in `postgres/CONTEXT.md`.
 */
export interface Translated {
  /** Postgres text with one marker per SQLite `?`, in order. */
  readonly text: string;
  /** Per `?`: whether Postgres infers its type, so it is sent untyped. */
  readonly inferred: readonly boolean[];
  /** The statement opens, commits or rolls back a transaction. */
  readonly transaction: 'begin' | 'end' | null;
  /** A constant answer for a SQLite PRAGMA read, in place of a round trip. */
  readonly constant?: Readonly<Record<string, number>>;
}

/** The PRAGMAs the adapter issues at run time; any other is refused. */
const PRAGMAS: Readonly<Record<string, Omit<Translated, 'inferred'>>> = {
  'PRAGMA defer_foreign_keys=ON': { text: 'SET CONSTRAINTS ALL DEFERRED', transaction: null },
  'PRAGMA foreign_keys': { text: '', transaction: null, constant: { foreign_keys: 1 } },
  // Postgres ends SET CONSTRAINTS with the transaction, as SQLite clears defer_foreign_keys.
  'PRAGMA defer_foreign_keys': { text: '', transaction: null, constant: { defer_foreign_keys: 0 } },
};

function compact(sql: string): string {
  return sql.trim().replace(/;$/, '').replace(/\s+/g, ' ').trim();
}

function transactionKind(sql: string): Translated['transaction'] {
  const head = compact(sql).toUpperCase();
  if (/^BEGIN( (IMMEDIATE|EXCLUSIVE|DEFERRED))?( TRANSACTION)?$/.test(head)) return 'begin';
  return /^(COMMIT|END|ROLLBACK)( TRANSACTION)?$/.test(head) ? 'end' : null;
}

/** Drops `INDEXED BY name`: Postgres plans without hints. */
function dropIndexHints(tokens: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const by = significant(tokens, i + 1);
    if (isWord(tokens[i], 'INDEXED') && isWord(tokens[by], 'BY')) {
      i = significant(tokens, by + 1);
      continue;
    }
    out.push(tokens[i]!);
  }
  return out;
}

/** SQLite `a IS b` / `a IS NOT b` (b not NULL) as `IS [NOT] DISTINCT FROM`. */
function distinctFrom(tokens: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!isWord(tokens[i], 'IS')) {
      out.push(tokens[i]!);
      continue;
    }
    let at = significant(tokens, i + 1);
    const negated = isWord(tokens[at], 'NOT');
    if (negated) at = significant(tokens, at + 1);
    const operand = tokens[at];
    if (['NULL', 'TRUE', 'FALSE', 'DISTINCT'].some((keyword) => isWord(operand, keyword))) out.push(tokens[i]!);
    else {
      out.push({ kind: 'word', text: negated ? 'IS DISTINCT FROM ' : 'IS NOT DISTINCT FROM ' });
      i = at - 1;
    }
  }
  return out;
}

/** SQLite keeps an unquoted alias's case (`AS inProgress`); Postgres folds it unless quoted. */
function keepCase(tokens: Token[]): Token[] {
  return tokens.map((token) =>
    token.kind === 'word' && /[a-z]/.test(token.text) && /[A-Z]/.test(token.text)
      ? { kind: 'ident', text: `"${token.text}"` }
      : token,
  );
}

/** `INSERT OR IGNORE INTO …` as `INSERT INTO … ON CONFLICT DO NOTHING`. */
function orIgnore(tokens: Token[]): { tokens: Token[]; suffix: string } {
  const insert = significant(tokens, 0);
  const or = significant(tokens, insert + 1);
  const ignore = significant(tokens, or + 1);
  if (!isWord(tokens[insert], 'INSERT') || !isWord(tokens[or], 'OR') || !isWord(tokens[ignore], 'IGNORE')) {
    return { tokens, suffix: '' };
  }
  if (tokens.some((token) => isWord(token, 'RETURNING'))) throw new Error('INSERT OR IGNORE with RETURNING');
  return { tokens: [tokens[insert]!, ...tokens.slice(ignore + 1)], suffix: ' ON CONFLICT DO NOTHING' };
}

/** Translates one SQLite statement (or a `;`-separated script without parameters). */
export function translate(sql: string): Translated {
  const pragma = PRAGMAS[compact(sql)];
  if (pragma) return { ...pragma, inferred: [] };
  if (/^\s*PRAGMA\b/i.test(sql)) throw new Error('Unsupported PRAGMA on Postgres');
  const transaction = transactionKind(sql);
  if (transaction === 'begin') return { text: 'BEGIN', inferred: [], transaction };
  const tokens = tokenize(sql);
  const inferred = inferredParams(tokens);
  let index = 0;
  const marked = tokens.map((token) => (token.kind === 'param' ? { ...token, text: paramMarker(index++) } : token));
  const ignored = orIgnore(distinctFrom(dropIndexHints(keepCase(marked))));
  const body = translateTokens(ignored.tokens).trim().replace(/;$/, '');
  return { text: `${body}${ignored.suffix}`, inferred, transaction };
}

/** A bounded cache of translations, keyed by the SQLite text. */
export class TranslationCache {
  private readonly entries = new Map<string, Translated>();
  constructor(private readonly limit = 2048) {}

  get(sql: string): Translated {
    const hit = this.entries.get(sql);
    if (hit) {
      this.entries.delete(sql);
      this.entries.set(sql, hit);
      return hit;
    }
    const translated = translate(sql);
    if (this.entries.size >= this.limit) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(sql, translated);
    return translated;
  }
}

/** The text and values to send for one call of a translated statement. */
export function bind(translated: Translated, values: readonly unknown[]): { text: string; values: BoundValue[] } {
  return renderParams(translated.text, translated.inferred, values);
}
