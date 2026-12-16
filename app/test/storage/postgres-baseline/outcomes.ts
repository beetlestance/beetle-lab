import type { Outcome, TriggerCase } from './trigger-cases.js';

/** Outcome shorthands for the domain (b) case files. */
export const permit = (after?: string): Outcome => (after === undefined ? { outcome: 'permit' } : { outcome: 'permit', after });
export const abort = (message: string): Outcome => ({ outcome: 'abort', message });

export const ORDER = 'two triggers refuse: SQLite fires the newest first, Postgres fires in name order; both are conflict';
export const AFTER_C = 'the SQLite trigger that refuses first reads domain (c) tables, so Postgres has it only in domainBAfterCSql';

export const CALLBACK =
  'the SQLite callback also compares the key with the prepared original, which a bare flag lacks; Postgres reads only the phase';

/** SQLite refuses a purge-phase delete without a prepared original; Postgres admits the phase. */
export function phaseOnly(item: TriggerCase, sqlite: string): TriggerCase {
  return { ...item, expect: abort(sqlite), postgres: { expect: item.expect, why: CALLBACK } };
}

/**
 * A delete outside the table's purge phase: SQLite's migration 024 created `settlement_<t>_delete`
 * after recreating the table's retained trigger, so SQLite reports the settlement message first.
 */
export function settlementOrder(id: string, probe: string, setup: TriggerCase['setup'] = []): TriggerCase {
  return {
    id,
    setup,
    guards: { settlement: 'purge:runs' },
    probe,
    expect: abort('different settlement original'),
    postgres: { expect: abort('retained settlement original'), why: ORDER },
  };
}
