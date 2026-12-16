import type { GuardName } from '../../sqlite/guard-state/index.js';
import { guardFlag, quoteText } from '../dialect.js';

/**
 * Guard phase checks for the domain (c) triggers, beside `guardOpen` and `guardOutside` in
 * `common.ts`. Each replaces a SQLite callback that returned 1 only for the exact prepared row of
 * an open frame: Postgres sees the phase alone, and P3's executors check the row first
 * (`expectAdmitted`), so a write in the right phase with other values is refused by the executor,
 * not the trigger.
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
