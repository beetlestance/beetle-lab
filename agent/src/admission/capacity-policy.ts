import { createHash } from 'node:crypto';
import { encodeCanonicalJson } from '@beetle/contracts';
import type {
  CapacityPolicyChange,
  CapacityPolicyStatus,
  PolicyPool,
  PolicyRecord,
  PolicyRefusal,
  PolicyReceipt,
  StoredReceipt,
} from './capacity-policy-types.js';
import type { PoolConfiguration, RuntimeObservation } from './types.js';
export type {
  CapacityPolicyChange,
  CapacityPolicyStatus,
  PolicyPool,
  PolicyRecord,
  PolicyRefusal,
  PolicyReceipt,
  StoredReceipt,
} from './capacity-policy-types.js';

export class PolicyConflict extends Error {
  constructor() {
    super('Capacity policy request conflicts with its receipt');
  }
}
/** Receipts kept for requestId replay; older request IDs are forgotten (documented bound). */
export const POLICY_RECEIPTS = 64;
/** A request is checked against a sample no older than this; the agent status calls older samples stale. */
export const POLICY_OBSERVATION_MS = 5000;
const pick = (pool: PolicyPool): PolicyPool => ({ cpuMillis: pool.cpuMillis, memoryBytes: pool.memoryBytes });
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Digest of the installed capacity fields; offline capacity or setup changes to them reset the record. */
export function baselineDigest(configuration: PoolConfiguration): string {
  const { pool, perRun, controlReserve, headroom } = configuration;
  return sha256(
    `beetle-lab.capacity-baseline.v1\n${encodeCanonicalJson({ pool, perRun, controlReserve, headroom }, 4096)}`,
  );
}
export function requestDigest(change: CapacityPolicyChange): string {
  return sha256(encodeCanonicalJson({ expectedVersion: change.expectedVersion, pool: pick(change.pool) }, 1024));
}
/**
 * Keep a record bound to an unchanged baseline; otherwise start from the installed pool again.
 * A changed baseline bumps the version so stale requests conflict, and refuses a pending request.
 */
export function reconcileBaseline(
  record: PolicyRecord | null,
  configuration: PoolConfiguration,
  now: number,
): PolicyRecord {
  const digest = baselineDigest(configuration);
  if (record?.baselineDigest === digest) return record;
  const baseline = pick(configuration.pool);
  if (!record) return { baselineDigest: digest, baseline, version: 0, adopted: baseline, receipts: [] };
  return {
    baselineDigest: digest,
    baseline,
    version: record.version + 1,
    adopted: baseline,
    receipts: settlePending(record.receipts, 'baseline_changed', now),
  };
}
export function effectiveConfiguration(configuration: PoolConfiguration, record: PolicyRecord): PoolConfiguration {
  return { ...configuration, pool: { ...configuration.pool, ...pick(record.adopted) } };
}
/** What Docker can give runs: measured daemon totals minus control reserve and headroom, or null. */
export function policyLimit(
  observation: RuntimeObservation | null,
  configuration: PoolConfiguration,
  now: number,
): PolicyPool | null {
  if (!observation || observation.status !== 'known') return null;
  if (observation.observedAt > now || now - observation.observedAt > POLICY_OBSERVATION_MS) return null;
  const provenance = observation.capacityProvenance;
  if (provenance.cpuMillis !== 'docker-info' || provenance.memoryBytes !== 'docker-info') return null;
  const room = (name: keyof PolicyPool) =>
    observation.capacity[name] - configuration.controlReserve[name] - configuration.headroom[name];
  return { cpuMillis: room('cpuMillis'), memoryBytes: room('memoryBytes') };
}
function refusal(
  record: PolicyRecord,
  change: CapacityPolicyChange,
  limit: PolicyPool | null,
  configuration: PoolConfiguration,
): PolicyRefusal | undefined {
  const { pool } = change;
  if (change.expectedVersion !== record.version) return 'version_conflict';
  if (!limit) return 'capacity_unknown';
  if (pool.cpuMillis > limit.cpuMillis || pool.memoryBytes > limit.memoryBytes) return 'above_limit';
  // The pool may go below the per-run ceilings, but not below the smallest run an engine accepts.
  if (
    configuration.profiles.some(
      ({ minimum }) => pool.cpuMillis < minimum.cpuMillis || pool.memoryBytes < minimum.memoryBytes,
    )
  )
    return 'below_run_ceiling';
  return undefined;
}
function settlePending(receipts: StoredReceipt[], reason: PolicyRefusal, now: number): StoredReceipt[] {
  return receipts.map((item) =>
    item.state === 'pending'
      ? { ...item, state: 'refused', reason, decidedAtMs: Math.max(now, item.requestedAtMs) }
      : item,
  );
}
function bounded(receipts: StoredReceipt[]): StoredReceipt[] {
  const result = [...receipts];
  while (result.length > POLICY_RECEIPTS) {
    const index = result.findIndex((item) => item.state !== 'pending');
    result.splice(index < 0 ? 0 : index, 1);
  }
  return result;
}
export interface ChangeContext {
  configuration: PoolConfiguration;
  limit: PolicyPool | null;
  /** True when no reservation is charged, so lowering the pool cannot strand admitted work. */
  idle: boolean;
  now: number;
}
/**
 * Decide one request. Growing both CPU and memory is adopted at once: admission re-sums charged
 * reservations against the pool on every decision, so a larger pool keeps them within it. Any
 * lowering waits until nothing is charged. A newer accepted request supersedes a pending one.
 */
export function decideChange(
  record: PolicyRecord,
  change: CapacityPolicyChange,
  context: ChangeContext,
): { record: PolicyRecord; receipt: StoredReceipt } {
  const digest = requestDigest(change);
  const existing = record.receipts.find((item) => item.requestId === change.requestId);
  if (existing) {
    if (existing.requestDigest !== digest) throw new PolicyConflict();
    return { record, receipt: existing };
  }
  const base = { requestId: change.requestId, requestDigest: digest, pool: pick(change.pool) };
  const refused = refusal(record, change, context.limit, context.configuration);
  if (refused) {
    const receipt: StoredReceipt = {
      ...base,
      version: record.version,
      state: 'refused',
      reason: refused,
      requestedAtMs: context.now,
      decidedAtMs: context.now,
    };
    return { record: { ...record, receipts: bounded([...record.receipts, receipt]) }, receipt };
  }
  const grows = base.pool.cpuMillis >= record.adopted.cpuMillis && base.pool.memoryBytes >= record.adopted.memoryBytes;
  const adopt = grows || context.idle;
  const receipt: StoredReceipt = {
    ...base,
    version: record.version + 1,
    state: adopt ? 'adopted' : 'pending',
    requestedAtMs: context.now,
    ...(adopt ? { decidedAtMs: context.now } : {}),
  };
  const receipts = bounded([...settlePending(record.receipts, 'superseded', context.now), receipt]);
  return {
    record: { ...record, version: receipt.version, adopted: adopt ? base.pool : record.adopted, receipts },
    receipt,
  };
}
/** Adopt the pending request once nothing is charged; otherwise leave the record unchanged. */
export function adoptPending(record: PolicyRecord, idle: boolean, now: number): PolicyRecord {
  const pending = record.receipts.find((item) => item.state === 'pending');
  if (!pending || !idle) return record;
  const decidedAtMs = Math.max(now, pending.requestedAtMs);
  return {
    ...record,
    adopted: pick(pending.pool),
    receipts: record.receipts.map((item) =>
      item === pending ? { ...item, state: 'adopted' as const, decidedAtMs } : item,
    ),
  };
}
export function publicReceipt(receipt: StoredReceipt): PolicyReceipt {
  const { requestDigest: _digest, ...value } = receipt;
  void _digest;
  return value;
}
export function policyStatus(record: PolicyRecord): CapacityPolicyStatus {
  const latest = record.receipts.at(-1);
  return {
    version: record.version,
    baseline: pick(record.baseline),
    adopted: pick(record.adopted),
    ...(latest ? { latest: publicReceipt(latest) } : {}),
  };
}
export function hasPending(record: PolicyRecord): boolean {
  return record.receipts.some((item) => item.state === 'pending');
}
