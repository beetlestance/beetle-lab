import { SqlError } from '../sqlite/connection.js';
import { StorageError } from '../sqlite/protocol.js';
import type { ErrorCode } from '../sqlite/protocol.js';
import { BridgeError } from './bridge.js';
import type { BridgeFailure } from './bridge.js';

/**
 * Postgres failures as the metadata adapter's errors (plan P5). A refusal the schema raises is
 * `conflict`, as SQLite's constraint codes are: class 23 (CHECK, UNIQUE, FOREIGN KEY, NOT NULL and
 * the baseline's `beetle_abort`, 23000) and 22P02, a non-integer bound to a `bigint` column
 * (postgres/CONTEXT.md). A lost or refused server is `unavailable`: class 08 and 57P01–57P05.
 * A statement the server cannot run (syntax, an undefined name or a type, class 42; a data or cardinality
 * exception, classes 22 and 21; a program limit such as an oversized row or too deep a value, class 54; an
 * unsupported feature, 0A) is about that one operation, not a lost store: `internal`, which fails the operation
 * and leaves the backend up. Every other SQLSTATE takes `safeCode`'s mapping, `unavailable`: a full disk or
 * exhausted server (class 53) stays fatal.
 */
export const SQLSTATE_CODES: readonly (readonly [pattern: RegExp, code: ErrorCode])[] = Object.freeze([
  [/^23[0-9A-Z]{3}$/, 'conflict'],
  [/^22P02$/, 'conflict'],
  [/^08[0-9A-Z]{3}$/, 'unavailable'],
  [/^57P0[1-5]$/, 'unavailable'],
  [/^(21[0-9A-Z]{3}|22[0-9A-Z]{3}|42[0-9A-Z]{3}|54[0-9A-Z]{3}|0A000)$/, 'internal'],
]);

/** The adapter code for a SQLSTATE, or undefined when it takes the internal mapping. */
export function sqlstateCode(sqlstate: string): ErrorCode | undefined {
  return SQLSTATE_CODES.find(([pattern]) => pattern.test(sqlstate))?.[1];
}

/** A classified server error that keeps its SQLSTATE and the server's message in process. */
export class PostgresSqlError extends SqlError {
  constructor(
    readonly sqlstate: string,
    readonly detail: string,
    options?: ErrorOptions,
  ) {
    super('constraint', options);
    this.name = 'PostgresSqlError';
    this.message = detail;
  }
}

/** The bridge failures that are not server errors: `owned` when another backend holds the lock. */
function bridgeCode(failure: BridgeFailure): ErrorCode {
  return failure.reason === 'owned' ? 'owned' : 'unavailable';
}

/**
 * The error a statement throws. A constraint refusal is a `SqlError`, so `safeCode` maps it to
 * `conflict` exactly as a SQLite one; everything else is a `StorageError` with its code.
 */
export function postgresError(error: unknown): Error {
  if (!(error instanceof BridgeError)) return new StorageError('unavailable', [], { cause: error });
  const failure = error.failure;
  if (failure.reason !== 'sql') return new StorageError(bridgeCode(failure), [], { cause: error });
  const sqlstate = failure.sqlstate ?? '';
  const code = sqlstateCode(sqlstate);
  if (code === 'conflict') return new PostgresSqlError(sqlstate, failure.message ?? '', { cause: error });
  return new StorageError(code ?? 'unavailable', [], { cause: error });
}

/**
 * One line per statement the server or translator refused as `internal`: the SQLSTATE (or `untranslatable`) and
 * the statement text, which holds placeholders only, never a bound value. This is the only trace of such a defect.
 */
export function reportStatementFailure(sqlstate: string, statement: string): void {
  const line = { component: 'metadata', event: 'statement_failed', sqlstate, statement: statement.slice(0, 240) };
  process.stderr.write(`${JSON.stringify(line)}\n`);
}
