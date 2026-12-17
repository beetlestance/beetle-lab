import type { GuardName } from '../../sqlite/guard-state/index.js';
import { guardFlag, guardRowIs, quoteText } from '../dialect.js';

/**
 * Guard phase checks for the baseline triggers, beside `guardOpen` and `guardOutside` in
 * `common.ts`. Each replaces a SQLite callback that returned 1 only for the exact prepared row of
 * an open frame. The `*Row` forms also compare the row's key columns with the frame's row key
 * (`guardRowIs`, P5), so a write in the right phase for another row is refused as on SQLite; the
 * prepared values beyond the key (bodies, digests, counters) are checked by P3's executors first
 * (`expectAdmitted`).
 */
/** The terminal Run states. */
export const TERMINAL = "('finished','cancelled','errored')";

/** A plpgsql trigger function running `body` (a list of `abortIf` checks) and keeping the row. */
export function triggerFunction(name: string, body: string): string {
  return `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN\n${body}\n RETURN NEW; END $$;\n`;
}

/** One plpgsql check: SQLite's `SELECT CASE WHEN condition THEN RAISE(ABORT, message) END`. */
export function abortIf(condition: string, message: string): string {
  return ` IF ${condition}\n THEN PERFORM beetle_abort(${quoteText(message)}); END IF;`;
}

const phases = (allowed: readonly string[]) => allowed.map(quoteText).join(',');

/**
 * `callback(…) IS NOT 1` for a callback that answers 0 with no frame open: true when the guard is
 * clear or in any phase but `allowed`.
 */
export function guardNotIn(guard: GuardName, allowed: readonly string[]): string {
  return `coalesce(${guardFlag(guard)} NOT IN (${phases(allowed)}), true)`;
}

/** `callback(…) IS 1`: true only while the guard is in one of the `allowed` phases. */
export function guardIn(guard: GuardName, allowed: readonly string[]): string {
  return `coalesce(${guardFlag(guard)} IN (${phases(allowed)}), false)`;
}

/** `guardNotIn`, or the open frame names another row than `columns`: SQLite's `callback(row) IS NOT 1`. */
export function guardNotInRow(guard: GuardName, allowed: readonly string[], columns: readonly string[]): string {
  return `(${guardNotIn(guard, allowed)} OR NOT ${guardRowIs(guard, columns)})`;
}

/** `guardIn` for the frame's own row only: SQLite's `callback(row) IS 1`. */
export function guardInRow(guard: GuardName, allowed: readonly string[], columns: readonly string[]): string {
  return `(${guardIn(guard, allowed)} AND ${guardRowIs(guard, columns)})`;
}

/**
 * The guard is open, and in a phase but `allowed` or for another row than `columns`: SQLite's
 * `<guard>_active()=1 AND callback(row) IS NOT 1`. A clear guard refuses nothing.
 */
export function guardOutsideRow(guard: GuardName, allowed: readonly string[], columns: readonly string[]): string {
  const flag = guardFlag(guard);
  return `(${flag} IS NOT NULL AND (${flag} NOT IN (${phases(allowed)}) OR NOT ${guardRowIs(guard, columns)}))`;
}
