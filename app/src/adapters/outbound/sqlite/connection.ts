/**
 * The connection seam: the part of a SQL connection the metadata adapter uses, so a second
 * dialect's worker (Postgres, plan P5) can stand behind the same modules. It is synchronous by
 * design; decision 044's amendment puts the Postgres driver behind an `Atomics.wait` bridge.
 *
 * The SQLite implementation is `node:sqlite`'s own `DatabaseSync`, adopted structurally rather
 * than wrapped: `schema.ts` opens it and hands it to the Store as a `SqlConnection`. That costs
 * nothing per statement and keeps the handle's identity, which the guard modules key their
 * per-connection state on. `app/test/storage/connection.test.ts` holds `DatabaseSync` to this shape.
 */

/** A bound parameter, as `node:sqlite` accepts it. */
export type SqlInputValue = null | number | bigint | string | NodeJS.ArrayBufferView;
/** A column value, as `node:sqlite` returns it. */
export type SqlOutputValue = null | number | bigint | string | NodeJS.NonSharedUint8Array;
export type SqlRow = Record<string, SqlOutputValue>;
export type SqlNamedParameters = Record<string, SqlInputValue>;

export interface SqlChanges {
  changes: number | bigint;
  /** SQLite rowid of the last insert; only `execution-order.ts` reads it. */
  lastInsertRowid: number | bigint;
}

export interface SqlStatement {
  run(...parameters: SqlInputValue[]): SqlChanges;
  get(...parameters: SqlInputValue[]): SqlRow | undefined;
  get(named: SqlNamedParameters, ...parameters: SqlInputValue[]): SqlRow | undefined;
  all(...parameters: SqlInputValue[]): SqlRow[];
}

/** Options for a SQLite user function: SQLite only. */
export interface SqliteFunctionOptions {
  deterministic?: boolean;
  directOnly?: boolean;
  useBigIntArguments?: boolean;
  varargs?: boolean;
}
export type SqliteFunction = (...args: SqlOutputValue[]) => SqlInputValue;

export interface SqlConnection {
  prepare(sql: string): SqlStatement;
  /** Runs one or more statements without parameters or results. */
  exec(sql: string): void;
  /** True while an explicit transaction is open. */
  readonly isTransaction: boolean;
  close(): void;
  /**
   * SQLite only: registers a JavaScript function that SQL and triggers can call. The guard
   * modules use it; plan P3 replaces those guards, and a Postgres connection will not have it.
   */
  function(name: string, options: SqliteFunctionOptions, fn: SqliteFunction): void;
  function(name: string, fn: SqliteFunction): void;
}

/** The failures callers distinguish; every other driver error is `unavailable`. */
export type SqlFailure = 'busy' | 'constraint';

/** A classified driver failure, for a dialect whose driver errors need translating. */
export class SqlError extends Error {
  constructor(
    readonly failure: SqlFailure,
    options?: ErrorOptions,
  ) {
    super(`SQL ${failure}`, options);
    this.name = 'SqlError';
  }
}

/** Classifies a thrown value: a `SqlError`, or a `node:sqlite` error by its SQLite `errcode`. */
export function sqlFailure(error: unknown): SqlFailure | undefined {
  if (error instanceof SqlError) return error.failure;
  if (typeof error !== 'object' || error === null || !('errcode' in error)) return undefined;
  // SQLITE_BUSY (5) and SQLITE_LOCKED (6): another connection owns the database.
  if (error.errcode === 5 || error.errcode === 6) return 'busy';
  // SQLITE_CONSTRAINT (19) and its extended codes.
  if (typeof error.errcode === 'number' && (error.errcode & 255) === 19) return 'constraint';
  return undefined;
}
