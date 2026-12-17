import type { SqlConnection } from './connection.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import { isPostgres } from '../postgres/grams.js';

const INSERT_ORDER = 'INSERT INTO execution_orders(purpose,attempt_id) VALUES(?,?)';

/** The new row's queue order: SQLite's rowid, or the identity value Postgres returns (no rowid there). */
function insertedOrder(db: SqlConnection, purpose: string, attemptId: string): unknown {
  if (isPostgres(db)) return db.prepare(`${INSERT_ORDER} RETURNING queue_order`).get(purpose, attemptId)?.queue_order;
  return db.prepare(INSERT_ORDER).run(purpose, attemptId).lastInsertRowid;
}

export function nextExecutionOrder(
  db: SqlConnection,
  purpose: 'performance' | 'standalone_export',
  attemptId: string,
): number {
  requireRule(db.isTransaction, 'conflict');
  const order = Number(insertedOrder(db, purpose, attemptId));
  requireRule(Number.isSafeInteger(order) && order > 0, 'capacity_unavailable');
  return order;
}
