/**
 * A small SQL tokenizer for the runtime translator (`translate.ts`): enough of SQLite's lexical
 * grammar to rewrite the adapter's statements without touching string literals, quoted
 * identifiers or comments. Pure; it never interprets the statement.
 */
export type TokenKind = 'word' | 'string' | 'ident' | 'number' | 'param' | 'space' | 'punct';

export interface Token {
  kind: TokenKind;
  text: string;
}

const WORD = /^[A-Za-z_][A-Za-z0-9_$]*/;
const NUMBER = /^(?:0[xX][0-9a-fA-F]+|[0-9]+(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?|\.[0-9]+(?:[eE][-+]?[0-9]+)?)/;
const SPACE = /^\s+/;
const PUNCT = /^(?:<>|<=|>=|!=|==|\|\||::|[-+*/%<>=(),.;&|~])/;

function quoted(sql: string, at: number, quote: string): number {
  let i = at + 1;
  while (i < sql.length) {
    if (sql[i] === quote) {
      if (sql[i + 1] !== quote) return i + 1;
      i += 2;
    } else i += 1;
  }
  throw new Error('Unterminated quoted SQL text');
}

function comment(sql: string, at: number): number {
  if (sql.startsWith('--', at)) {
    const end = sql.indexOf('\n', at);
    return end === -1 ? sql.length : end;
  }
  const end = sql.indexOf('*/', at + 2);
  if (end === -1) throw new Error('Unterminated SQL comment');
  return end + 2;
}

function matched(rest: string): Token | undefined {
  const space = SPACE.exec(rest)?.[0];
  if (space) return { kind: 'space', text: space };
  const word = WORD.exec(rest)?.[0];
  if (word) return { kind: 'word', text: word };
  const number = NUMBER.exec(rest)?.[0];
  if (number) return { kind: 'number', text: number };
  const punct = PUNCT.exec(rest)?.[0];
  return punct ? { kind: 'punct', text: punct } : undefined;
}

function quotedToken(sql: string, at: number): Token | undefined {
  const c = sql[at]!;
  if (c === "'") return { kind: 'string', text: sql.slice(at, quoted(sql, at, "'")) };
  if (c === '"' || c === '`') return { kind: 'ident', text: `"${sql.slice(at + 1, quoted(sql, at, c) - 1)}"` };
  if (sql.startsWith('--', at) || sql.startsWith('/*', at))
    return { kind: 'space', text: sql.slice(at, comment(sql, at)) };
  return undefined;
}

function paramToken(sql: string, at: number): Token | undefined {
  const c = sql[at]!;
  const after = sql[at + 1] ?? '';
  if (c === '?') {
    if (/[0-9]/.test(after)) throw new Error('Numbered SQLite parameters are not supported');
    return { kind: 'param', text: '?' };
  }
  if ((c === ':' || c === '@' || c === '$') && /[A-Za-z_]/.test(after))
    throw new Error('Named SQLite parameters are not supported');
  return undefined;
}

function next(sql: string, at: number): Token {
  const token = quotedToken(sql, at) ?? paramToken(sql, at) ?? matched(sql.slice(at));
  if (!token) throw new Error(`Unsupported SQL character: ${sql[at]}`);
  return token;
}

/** Splits `sql` into tokens; joining their `text` gives the statement back. */
export function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  for (let at = 0; at < sql.length;) {
    const token = next(sql, at);
    // Every token, a re-quoted identifier included, is exactly as long as its source text.
    at += token.text.length;
    tokens.push(token);
  }
  return tokens;
}

/** True for a token that is the keyword `word`, case-insensitively. */
export function isWord(token: Token | undefined, word: string): boolean {
  return token?.kind === 'word' && token.text.toUpperCase() === word;
}

/** The index of the next non-space token at or after `from`, or -1. */
export function significant(tokens: readonly Token[], from: number, step: 1 | -1 = 1): number {
  for (let i = from; i >= 0 && i < tokens.length; i += step) if (tokens[i]!.kind !== 'space') return i;
  return -1;
}

/** The index of the `)` closing the `(` at `open`. */
export function closing(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const text = tokens[i]!.kind === 'punct' ? tokens[i]!.text : '';
    if (text === '(') depth += 1;
    else if (text === ')' && --depth === 0) return i;
  }
  throw new Error('Unbalanced SQL parentheses');
}

/** The top-level comma-separated arguments between `open` and its closing parenthesis. */
export function argumentsOf(tokens: readonly Token[], open: number): Token[][] {
  const end = closing(tokens, open);
  const args: Token[][] = [[]];
  let depth = 0;
  for (let i = open + 1; i < end; i++) {
    const token = tokens[i]!;
    if (token.kind === 'punct' && token.text === '(') depth += 1;
    if (token.kind === 'punct' && token.text === ')') depth -= 1;
    if (depth === 0 && token.kind === 'punct' && token.text === ',') args.push([]);
    else args.at(-1)!.push(token);
  }
  return args;
}

export function joined(tokens: readonly Token[]): string {
  return tokens.map((token) => token.text).join('');
}
