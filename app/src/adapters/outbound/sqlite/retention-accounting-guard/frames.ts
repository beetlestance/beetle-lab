import type { SqlConnection } from '../connection.js';
import { requireFact } from '../retention-accounting/facts.js';
import { guardState } from '../guard-state/index.js';
import type { Frame } from './types.js';
/**
 * The prepared frame of each connection; only this folder's fixed executors set one. The phase is
 * mirrored into the `retention` guard flag (`<kind>:<phase>`), which is all a trigger may read
 * without calling back into Node; the prepared values stay for the pre-write checks and SQLite's
 * defence-in-depth callbacks.
 */
export const frames = new WeakMap<SqlConnection, Frame>();
export const registered = new WeakSet<SqlConnection>();
export function requireIdle(db: SqlConnection): void {
  const guards = guardState(db);
  requireFact(registered.has(db) && db.isTransaction && !frames.has(db) && guards.flag('retention') === null);
  requireFact(guards.flag('settlement') === null);
}
/** The workspace a frame writes in, as its guard row key; expiry and clock frames span the installation. */
function frameRow(f: Frame): readonly string[] | undefined {
  const scope =
    f.kind === 'reserve' || f.kind === 'completion' || f.kind === 'apply' ? f.prepared.snapshot.scope : undefined;
  return scope ? [scope.organizationId, scope.workspaceId] : undefined;
}
export function enterFrame(db: SqlConnection, f: Frame): void {
  guardState(db).raise('retention', `${f.kind}:${f.phase}`, frameRow(f));
  frames.set(db, f);
}
export function stepFrame<F extends Frame>(db: SqlConnection, f: F, phase: F['phase']): void {
  f.phase = phase;
  guardState(db).step('retention', `${f.kind}:${phase}`);
}
export function leaveFrame(db: SqlConnection): void {
  frames.delete(db);
  guardState(db).clear('retention');
}
