import type { prepareBackendSettlement } from '../backend-settlement/facts.js';
import { purgeOrder } from '../backend-settlement/purge-order.js';
import { expectAdmitted } from '../guard-state/index.js';

export type Prepared = ReturnType<typeof prepareBackendSettlement>;
/** The prepared permit. The phase lives in the `settlement` guard flag: insert, purge:<table>, usage, replay. */
export interface SettlementPermit {
  readonly prepared: Prepared;
  readonly usage: readonly [number, number];
  /** [original_count, charged_bytes] before and after. */
  readonly replay: readonly [readonly [number, number], readonly [number, number]];
}
type Flag = string | null;
/** As the triggers pass counters: json_array(id, ...columns). */
export function counterTuple(values: readonly number[]): string {
  return JSON.stringify([1, ...values]);
}

/** backend_retired_insert: run_id, attempt_id, deletion_id, tombstone_json, tombstone_digest. */
export function settlementInsertAllowed(p: SettlementPermit | undefined, flag: Flag, row: readonly unknown[]): boolean {
  const [run, attempt, deletion, json, digest] = row;
  return (
    !!p &&
    flag === 'insert' &&
    run === p.prepared.ids.run &&
    attempt === p.prepared.ids.attempt &&
    deletion === p.prepared.ids.deletion &&
    json === p.prepared.json &&
    digest === p.prepared.digest
  );
}
/** settlement_<table>_delete: only the current purge table, only the prepared original key. */
export function settlementDeleteAllowed(p: SettlementPermit | undefined, flag: Flag, table: unknown, key: unknown) {
  const item = purgeOrder.find((value) => value[0] === table);
  return !!p && !!item && flag === `purge:${item[0]}` && p.prepared.ids[item[2]] === key;
}
/** retention_epoch_update during settlement: the Run delete's one epoch step. */
export function settlementEpochAllowed(p: SettlementPermit | undefined, flag: Flag, change: readonly unknown[]) {
  const [organization, workspace, before, after] = change;
  const epoch = p?.prepared.retentionEpoch;
  return (
    !!p &&
    !!epoch &&
    flag === 'purge:runs' &&
    organization === p.prepared.tombstone.organizationId &&
    workspace === p.prepared.tombstone.workspaceId &&
    before === epoch.before &&
    after === epoch.after
  );
}
/** settlement_usage_update and backend_replay_update, compared as the triggers' json_array tuples. */
export function settlementCounterAllowed(
  p: SettlementPermit | undefined,
  flag: Flag,
  change: readonly [unknown, unknown, unknown],
): boolean {
  const [kind, before, after] = change;
  if (!p) return false;
  if (kind === 'usage')
    return flag === 'usage' && before === counterTuple([p.usage[0]]) && after === counterTuple([p.usage[1]]);
  return (
    kind === 'replay' &&
    flag === 'replay' &&
    before === counterTuple(p.replay[0]) &&
    after === counterTuple(p.replay[1])
  );
}

/** Pre-write checks: each refuses as its trigger would, before the statement runs. */
export const admitSettlement = {
  insert(p: SettlementPermit, flag: Flag, row: readonly unknown[]): void {
    expectAdmitted(settlementInsertAllowed(p, flag, row), 'settlement requires validated transaction');
  },
  purge(p: SettlementPermit, flag: Flag, table: string, key: unknown): void {
    expectAdmitted(settlementDeleteAllowed(p, flag, table, key), 'different settlement original');
  },
  usage(p: SettlementPermit, flag: Flag, before: number, after: number): void {
    const change = ['usage', counterTuple([before]), counterTuple([after])] as const;
    expectAdmitted(settlementCounterAllowed(p, flag, change), 'different settlement credit');
  },
  replay(p: SettlementPermit, flag: Flag, before: readonly number[], after: readonly number[]): void {
    const change = ['replay', counterTuple(before), counterTuple(after)] as const;
    expectAdmitted(settlementCounterAllowed(p, flag, change), 'replay counter requires settlement');
  },
};
