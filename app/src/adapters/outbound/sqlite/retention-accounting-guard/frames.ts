import type { DatabaseSync } from 'node:sqlite';
import { requireFact } from '../retention-accounting/facts.js';
import type { Frame } from './types.js';
/** The live frame of each connection; only this folder's fixed executors set one. */
export const frames = new WeakMap<DatabaseSync, Frame>();
export const registered = new WeakSet<DatabaseSync>();
export function requireIdle(db: DatabaseSync): void {
  requireFact(registered.has(db) && db.isTransaction && !frames.has(db));
  requireFact(db.prepare('SELECT backend_settlement_active() n').get()?.n === 0);
}
