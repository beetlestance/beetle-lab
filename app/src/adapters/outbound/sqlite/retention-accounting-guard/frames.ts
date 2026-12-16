import type { SqlConnection } from '../connection.js';
import { requireFact } from '../retention-accounting/facts.js';
import type { Frame } from './types.js';
/** The live frame of each connection; only this folder's fixed executors set one. */
export const frames = new WeakMap<SqlConnection, Frame>();
export const registered = new WeakSet<SqlConnection>();
export function requireIdle(db: SqlConnection): void {
  requireFact(registered.has(db) && db.isTransaction && !frames.has(db));
  requireFact(db.prepare('SELECT backend_settlement_active() n').get()?.n === 0);
}
