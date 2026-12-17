import type { GuardName } from '../../../src/adapters/outbound/sqlite/guard-state/index.js';
import { id } from './fixture.js';
import type { Outcome, TriggerCase } from './trigger-cases.js';

/** Outcome shorthands for the domain (b) case files. */
export const permit = (after?: string): Outcome => (after === undefined ? { outcome: 'permit' } : { outcome: 'permit', after });
export const abort = (message: string): Outcome => ({ outcome: 'abort', message });

export const ORDER = 'two triggers refuse: SQLite fires the newest first, Postgres fires in name order; both are conflict';

export const CALLBACK =
  'the SQLite callback compares the before/after counters with the prepared frame; a counter row (id=1) has no row key, so Postgres reads only the phase';

/** A stored ID that names no fixture row: the last part of an "other row" key. */
export const OTHER_ROW = id(0xfff);

export const OWN_ROW =
  "the frame's own row: SQLite's callback also compares the prepared bodies, which only an executor holds, so SQLite's side is the `_other_row` case";

type RowKeyedCase = TriggerCase & { rows: Partial<Record<GuardName, readonly string[]>> };

/**
 * An in-frame write that the trigger compares with the frame's row key (P5). `item.rows` names
 * the probed row. `<id>_other_row` raises the same frame for another row (its last key part
 * replaced): both engines refuse with `sqlite`, or Postgres with `order` where two triggers refuse.
 * `<id>` raises it for the probed row and runs on Postgres only, where the key is all a trigger
 * compares; SQLite compares the prepared bodies, which a case runner has no executor to hold.
 */
export function rowKeyed(item: RowKeyedCase, sqlite: string, order?: string): TriggerCase[] {
  const other = Object.fromEntries(Object.entries(item.rows).map(([guard, key]) => [guard, [...key.slice(0, -1), OTHER_ROW]]));
  const refused: TriggerCase = { ...item, id: `${item.id}_other_row`, rows: other, expect: abort(sqlite) };
  return [order ? { ...refused, postgres: { expect: abort(order), why: ORDER } } : refused, { ...item, postgresOnly: OWN_ROW }];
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
