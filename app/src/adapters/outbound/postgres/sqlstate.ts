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
 * Every other SQLSTATE has no class here and takes `safeCode`'s internal mapping, `unavailable`.
 */
export const SQLSTATE_CODES: readonly (readonly [pattern: RegExp, code: ErrorCode])[] = Object.freeze([
  [/^23[0-9A-Z]{3}$/, 'conflict'],
  [/^22P02$/, 'conflict'],
  [/^08[0-9A-Z]{3}$/, 'unavailable'],
  [/^57P0[1-5]$/, 'unavailable'],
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
