import type { SqlConnection } from '../connection.js';

/** Guards whose triggers read a transaction-local frame flag instead of calling back into Node. */
export type GuardName = 'retention' | 'settlement' | 'cleanup_ack' | 'stopped_history' | 'source_stopped_history';

/**
 * The frame flag a trigger may read: one per guard, raised only inside a fixed synchronous
 * executor and cleared in its `finally`. It says which frame and phase is open and, since P5,
 * which row the frame may write (its key: the IDs that name the row, never prepared bodies); the
 * application still checks the prepared values before each write (see `expectAdmitted`).
 *
 * SQLite (here): an in-process map that `db.function` callbacks such as
 * `backend_settlement_active()` read. PostgreSQL: `set_config('beetle.<guard>', flag, true)` and
 * `set_config('beetle.<guard>_row', key, true)` (that is, `SET LOCAL`), read by plpgsql triggers
 * through `current_setting(…, true)`, with '' or NULL meaning clear; the transaction's end clears both.
 */
export interface GuardState {
  /** The raised flag, or null when the guard is clear. */
  flag(guard: GuardName): string | null;
  /** The encoded row key of the open frame (`guardRowKey`), or null when it names none. */
  row(guard: GuardName): string | null;
  /** Raises a clear guard. Callers refuse nesting with their own code first; this is the backstop. */
  raise(guard: GuardName, flag: string, row?: readonly string[]): void;
  /** Moves a raised guard to its next phase; a given `row` replaces the key, else it is kept. */
  step(guard: GuardName, flag: string, row?: readonly string[]): void;
  /** Clears the guard; always safe, so executors call it in `finally`. */
  clear(guard: GuardName): void;
}

/** Short tokens such as `reserve:snapshot` or `purge:runs`: safe as a Postgres setting value. */
const FLAG = /^[a-z_]+(:[a-z_]+)*$/;
/** Row key parts are stored identifiers: UUIDs, hex digests and table names. */
const ROW_PART = /^[A-Za-z0-9_.:-]{1,128}$/;
/** Joins key parts; triggers build the same text with `concat_ws(chr(31), …)`. */
export const GUARD_ROW_SEPARATOR = '\u001f';
interface Frame {
  flag: string;
  row: string | null;
}
const flags = new WeakMap<SqlConnection, Map<GuardName, Frame>>();

function checked(flag: string): string {
  if (!FLAG.test(flag) || flag.length > 64) throw new Error('Invalid guard flag');
  return flag;
}
/** The setting text of a row key: its parts, each a stored identifier, joined by U+001F. */
export function guardRowKey(parts: readonly string[]): string {
  if (parts.length < 1 || parts.length > 8 || parts.some((part) => !ROW_PART.test(part)))
    throw new Error('Invalid guard row');
  return parts.join(GUARD_ROW_SEPARATOR);
}
function table(db: SqlConnection): Map<GuardName, Frame> {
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
    flag: (guard) => flags.get(db)?.get(guard)?.flag ?? null,
    row: (guard) => flags.get(db)?.get(guard)?.row ?? null,
    raise(guard, flag, row) {
      const map = table(db);
      if (map.has(guard)) throw new Error('Guard frame already open');
      map.set(guard, { flag: checked(flag), row: row ? guardRowKey(row) : null });
    },
    step(guard, flag, row) {
      const frame = table(db).get(guard);
      if (!frame) throw new Error('Guard frame not open');
      frame.flag = checked(flag);
      if (row) frame.row = guardRowKey(row);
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
