import type { SqlConnection } from '../connection.js';

/** Guards whose triggers read a transaction-local frame flag instead of calling back into Node. */
export type GuardName = 'retention' | 'settlement' | 'cleanup_ack' | 'stopped_history' | 'source_stopped_history';

/**
 * The frame flag a trigger may read: one per guard, raised only inside a fixed synchronous
 * executor and cleared in its `finally`. It says which frame and phase is open, never the
 * prepared values; the application checks those before each write (see `expectAdmitted`).
 *
 * SQLite (here): an in-process map that `db.function` callbacks such as
 * `backend_settlement_active()` read. PostgreSQL: `set_config('beetle.<guard>', flag, true)`
 * (that is, `SET LOCAL`), read by plpgsql triggers as `current_setting('beetle.<guard>', true)`,
 * with '' or NULL meaning clear; a rollback or commit clears it as the transaction ends.
 */
export interface GuardState {
  /** The raised flag, or null when the guard is clear. */
  flag(guard: GuardName): string | null;
  /** Raises a clear guard. Callers refuse nesting with their own code first; this is the backstop. */
  raise(guard: GuardName, flag: string): void;
  /** Moves a raised guard to its next phase. */
  step(guard: GuardName, flag: string): void;
  /** Clears the guard; always safe, so executors call it in `finally`. */
  clear(guard: GuardName): void;
}

/** Short tokens such as `reserve:snapshot` or `purge:runs`: safe as a Postgres setting value. */
const FLAG = /^[a-z_]+(:[a-z_]+)*$/;
const flags = new WeakMap<SqlConnection, Map<GuardName, string>>();

function checked(flag: string): string {
  if (!FLAG.test(flag) || flag.length > 64) throw new Error('Invalid guard flag');
  return flag;
}
function table(db: SqlConnection): Map<GuardName, string> {
  let map = flags.get(db);
  if (!map) {
    map = new Map();
    flags.set(db, map);
  }
  return map;
}

/** A connection that keeps its own flags (Postgres: `SET LOCAL beetle.<guard>`, plan P5). */
function ownState(db: SqlConnection): GuardState | undefined {
  const own: unknown = (db as { guardState?: unknown }).guardState;
  return own !== null && typeof own === 'object' ? (own as GuardState) : undefined;
}

/**
 * The connection's guard flags: its own when it keeps them (Postgres), else the SQLite
 * implementation, per connection and in process, never visible to SQL except through callbacks.
 */
export function guardState(db: SqlConnection): GuardState {
  const own = ownState(db);
  if (own) return own;
  return {
    flag: (guard) => flags.get(db)?.get(guard) ?? null,
    raise(guard, flag) {
      const map = table(db);
      if (map.has(guard)) throw new Error('Guard frame already open');
      map.set(guard, checked(flag));
    },
    step(guard, flag) {
      const map = table(db);
      if (!map.has(guard)) throw new Error('Guard frame not open');
      map.set(guard, checked(flag));
    },
    clear: (guard) => void flags.get(db)?.delete(guard),
  };
}

/** SQLite's own codes, so `safeCode` and callers see an application refusal exactly as the trigger's. */
const TRIGGER_ABORT = 1811;
const CHECK_FAILED = 275;
function constraintError(errcode: number, message: string): Error {
  return Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode, errstr: 'constraint failed' });
}

/** The pre-write value check: refuses with the trigger's `RAISE(ABORT, message)` before any statement runs. */
export function expectAdmitted(allowed: boolean | number, message: string): void {
  if (allowed !== true && allowed !== 1) throw constraintError(TRIGGER_ABORT, message);
}

/** As `expectAdmitted`, for a value a table CHECK constraint guards. */
export function expectChecked(allowed: boolean, expression: string): void {
  if (!allowed) throw constraintError(CHECK_FAILED, `CHECK constraint failed: ${expression}`);
}
