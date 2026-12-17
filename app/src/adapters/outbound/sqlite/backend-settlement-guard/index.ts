import type { SqlConnection } from '../connection.js';
import type { Run } from '@beetle/contracts/api';
import type { RunKey } from '../../../../ports/runs.js';
import type { BackendSettlementWrite } from '../../../../ports/output-settlement-metadata.js';
import { StorageError } from '../protocol.js';
import { storedInteger } from '../stored-values.js';
import { prepareBackendSettlement } from '../backend-settlement/facts.js';
import { purgeOrder } from '../backend-settlement/purge-order.js';
import { guardState } from '../guard-state/index.js';
import {
  admitSettlement,
  settlementCounterAllowed,
  settlementDeleteAllowed,
  settlementEpochAllowed,
  settlementInsertAllowed,
} from './checks.js';
import type { Prepared, SettlementPermit } from './checks.js';
const registered = new WeakSet<SqlConnection>();
const poisoned = new WeakSet<SqlConnection>();
/** SQLite only: the prepared permit the defence-in-depth trigger callbacks compare against. */
const permits = new WeakMap<SqlConnection, SettlementPermit>();
function requireFact(value: unknown): asserts value {
  if (!value) throw new StorageError('conflict');
}
export function assertSettlementConnection(db: SqlConnection): void {
  if (poisoned.has(db)) throw new StorageError('unavailable');
}
/** No public permit setter, callback, or asynchronous authorization window. */
export function registerBackendSettlement(db: SqlConnection): void {
  if (registered.has(db)) return;
  const flag = () => guardState(db).flag('settlement');
  db.function('backend_settlement_active', { deterministic: false }, () => (flag() === null ? 0 : 1));
  db.function('backend_settlement_delete', { deterministic: false }, (table, key) =>
    settlementDeleteAllowed(permits.get(db), flag(), table, key) ? 1 : 0,
  );
  db.function('backend_settlement_epoch', { deterministic: false }, (organization, workspace, before, after) =>
    settlementEpochAllowed(permits.get(db), flag(), [organization, workspace, before, after]) ? 1 : 0,
  );
  db.function('backend_settlement_insert', { deterministic: false }, (run, attempt, deletion, json, digest) =>
    settlementInsertAllowed(permits.get(db), flag(), [run, attempt, deletion, json, digest]) ? 1 : 0,
  );
  db.function('backend_settlement_counter', { deterministic: false }, (kind, before, after) =>
    settlementCounterAllowed(permits.get(db), flag(), [kind, before, after]) ? 1 : 0,
  );
  registered.add(db);
}
function permit(db: SqlConnection, prepared: Prepared): SettlementPermit {
  const usage = storedInteger(
    db.prepare('SELECT charged_bytes FROM installation_storage_usage WHERE id=1').get()?.charged_bytes,
  );
  const stored = db.prepare('SELECT original_count,charged_bytes FROM backend_replay_storage WHERE id=1').get();
  const replay = {
    count: storedInteger(stored?.original_count, 0, Number.MAX_SAFE_INTEGER - 1),
    bytes: storedInteger(stored?.charged_bytes, 0, Number.MAX_SAFE_INTEGER - 2560),
  };
  requireFact(usage >= prepared.tombstone.refundedBytes + 2560 && replay.bytes === replay.count * 2560);
  return {
    prepared,
    usage: [usage, usage - prepared.tombstone.refundedBytes],
    replay: [
      [replay.count, replay.bytes],
      [replay.count + 1, replay.bytes + 2560],
    ],
  };
}
function insertRetired(db: SqlConnection, p: SettlementPermit): void {
  const { ids, tombstone, json, digest } = p.prepared;
  const row = [ids.run, ids.attempt, ids.deletion, json, digest] as const;
  admitSettlement.insert(p, guardState(db).flag('settlement'), row);
  requireFact(
    db
      .prepare(
        `INSERT INTO backend_retired_runs(run_id,attempt_id,deletion_id,organization_id,workspace_id,tombstone_json,tombstone_digest,charged_bytes)
   VALUES(?,?,?,?,?,?,?,2560)`,
      )
      .run(ids.run, ids.attempt, ids.deletion, tombstone.organizationId, tombstone.workspaceId, json, digest)
      .changes === 1,
  );
}
function purge(db: SqlConnection, p: SettlementPermit): void {
  const guards = guardState(db);
  for (const [table, column, key] of purgeOrder) {
    const id = p.prepared.ids[key];
    guards.step('settlement', `purge:${table}`, [id]);
    admitSettlement.purge(p, guards.flag('settlement'), table, id);
    requireFact(db.prepare(`DELETE FROM ${table} WHERE ${column}=?`).run(id).changes === p.prepared.counts.get(table));
    requireFact(!db.prepare(`SELECT 1 FROM ${table} WHERE ${column}=? LIMIT 1`).get(id));
  }
}
function writeCounters(db: SqlConnection, p: SettlementPermit): void {
  const guards = guardState(db);
  guards.step('settlement', 'usage', ['1']);
  admitSettlement.usage(p, guards.flag('settlement'), p.usage[0], p.usage[1]);
  requireFact(
    db
      .prepare('UPDATE installation_storage_usage SET charged_bytes=? WHERE id=1 AND charged_bytes=?')
      .run(p.usage[1], p.usage[0]).changes === 1,
  );
  guards.step('settlement', 'replay', ['1']);
  const [before, after] = p.replay;
  admitSettlement.replay(p, guards.flag('settlement'), before, after);
  requireFact(
    db
      .prepare(
        'UPDATE backend_replay_storage SET original_count=?,charged_bytes=? WHERE id=1 AND original_count=? AND charged_bytes=?',
      )
      .run(after[0], after[1], before[0], before[1]).changes === 1,
  );
}
/** Caller owns the standalone deferred-FK transaction through COMMIT or ROLLBACK. */
export function commitBackendSettlement(
  db: SqlConnection,
  runs: { get(key: RunKey): Run },
  write: BackendSettlementWrite,
) {
  assertSettlementConnection(db);
  const guards = guardState(db);
  requireFact(registered.has(db) && db.isTransaction && guards.flag('settlement') === null);
  const prepared = prepareBackendSettlement(db, runs, write);
  const p = permit(db, prepared);
  guards.raise('settlement', 'insert', [prepared.ids.run, prepared.ids.attempt, prepared.ids.deletion]);
  permits.set(db, p);
  try {
    insertRetired(db, p);
    purge(db, p);
    verifyRetainedEpoch(db, prepared);
    writeCounters(db, p);
    return prepared;
  } finally {
    permits.delete(db);
    guards.clear('settlement');
  }
}
function verifyRetainedEpoch(db: SqlConnection, p: Prepared): void {
  if (!p.retentionEpoch) return;
  requireFact(
    db
      .prepare('SELECT epoch FROM retention_workspace_epochs WHERE organization_id=? AND workspace_id=?')
      .get(p.tombstone.organizationId, p.tombstone.workspaceId)?.epoch === p.retentionEpoch.after,
  );
}
/** Failed rollback/restoration poisons every later Store command, even if native close fails. */
export function poisonSettlementConnection(db: SqlConnection): never {
  if (poisoned.has(db)) throw new StorageError('unavailable');
  poisoned.add(db);
  try {
    db.close();
  } catch {
    throw new StorageError('unavailable');
  }
  throw new StorageError('unavailable');
}
