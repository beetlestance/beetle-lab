import { purgeOrder } from '../../sqlite/backend-settlement/purge-order.js';
import { guardFlag, guardRowIs, quoteText } from '../dialect.js';
import { guardOpen, refuse } from './common.js';
import { guardOutsideRow } from './phases.js';

/**
 * The frame fences of a table that backend settlement purges (`purgeOrder` in
 * `sqlite/backend-settlement/purge-order.ts`). SQLite's migration 024 gave these tables other
 * messages than `frameFences`: an insert or update while settlement is open is
 * 'settlement original immutable', and a delete outside the table's own `purge:<table>` phase is
 * 'different settlement original'. `backend_settlement_delete(table, OLD.<column>)` compared the
 * row's purge key with the prepared original; Postgres compares it with the frame's row key, which
 * the executor steps to that original's ID with each `purge:<table>` phase (`guardRowIs`).
 */
export interface OriginalFences {
  /** The `retention_funding_<table>_<event>` triggers: all three, none, or only these events. */
  readonly retention: boolean | readonly RowEvent[];
  /** `settlement_<table>_delete`. */
  readonly settlementDelete: boolean;
  /** A trigger refusing any delete outside `purge:<table>`, whether or not settlement is open. */
  readonly retained?: { readonly name: string; readonly message: string };
}

type RowEvent = 'INSERT' | 'UPDATE' | 'DELETE';
const EVENTS: readonly RowEvent[] = ['INSERT', 'UPDATE', 'DELETE'];
const RETENTION = 'outside retention reservation';
const IMMUTABLE = 'settlement original immutable';

/** The column that keys a purged table's rows: `purgeOrder`'s, as the executor deletes them. */
function purgeKey(table: string): string {
  const item = purgeOrder.find((entry) => entry[0] === table);
  if (!item) throw new Error(`Not a settlement purge table: ${table}`);
  return `OLD.${item[1]}`;
}

/**
 * The settlement guard is not in `purge:<table>` for this row, including when it is clear:
 * SQLite's `backend_settlement_delete(table, OLD.<column>) IS NOT 1`.
 */
export function outsidePurge(table: string): string {
  const phase = quoteText(`purge:${table}`);
  return `(${guardFlag('settlement')} IS DISTINCT FROM ${phase} OR NOT ${guardRowIs('settlement', [purgeKey(table)])})`;
}

export function originalFences(table: string, fences: OriginalFences): string {
  const events = fences.retention === true ? EVENTS : fences.retention === false ? [] : fences.retention;
  const retention = events
    .map((event) =>
      refuse(
        `retention_funding_${table}_${event.toLowerCase()}`,
        `BEFORE ${event}`,
        table,
        RETENTION,
        guardOpen('retention'),
      ),
    )
    .join('');
  const remove = fences.settlementDelete
    ? refuse(
        `settlement_${table}_delete`,
        'BEFORE DELETE',
        table,
        'different settlement original',
        guardOutsideRow('settlement', [`purge:${table}`], [purgeKey(table)]),
      )
    : '';
  const retained = fences.retained
    ? refuse(fences.retained.name, 'BEFORE DELETE', table, fences.retained.message, outsidePurge(table))
    : '';
  return (
    retention +
    remove +
    refuse(`settlement_${table}_insert`, 'BEFORE INSERT', table, IMMUTABLE, guardOpen('settlement')) +
    refuse(`settlement_${table}_update`, 'BEFORE UPDATE', table, IMMUTABLE, guardOpen('settlement')) +
    retained
  );
}

/** The usual purge-order table: retention fences, settlement delete and 'retained settlement original'. */
export function purgedOriginal(table: string, retainedName: string): string {
  return originalFences(table, {
    retention: true,
    settlementDelete: true,
    retained: { name: retainedName, message: 'retained settlement original' },
  });
}
