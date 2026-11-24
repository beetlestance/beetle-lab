import type { DatabaseSync } from 'node:sqlite';
import { encodeJson } from '@beetle/contracts';
import type {
  AdmissionCommand,
  CapacityPolicyValue,
  PoolConfiguration,
  PolicyRecord,
  StoredReceipt,
} from '../admission/index.js';
import {
  adoptPending,
  decideChange,
  effectiveConfiguration,
  hasPending,
  policyLimit,
  policyStatus,
  publicReceipt,
  reconcileBaseline,
  PolicyConflict,
} from '../admission/index.js';
import { storedObservation } from './admission-data.js';
import { Failure } from './sql.js';

// An installed pool may be zero (the agent then reports itself unavailable); requests are positive.
const amount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const pool = (value: unknown) =>
  value !== null &&
  typeof value === 'object' &&
  amount((value as { cpuMillis?: unknown }).cpuMillis) &&
  amount((value as { memoryBytes?: unknown }).memoryBytes);

/** The record is written only by this module; anything else is corruption, never a fresh start. */
const wellFormed = (value: PolicyRecord) =>
  typeof value.baselineDigest === 'string' &&
  amount(value.version) &&
  pool(value.baseline) &&
  pool(value.adopted) &&
  Array.isArray(value.receipts) &&
  value.receipts.every((item: StoredReceipt) => typeof item.requestId === 'string' && pool(item.pool));
function storedRecord(raw: unknown): PolicyRecord | null {
  if (raw === null || raw === undefined) return null;
  let value: PolicyRecord | undefined;
  try {
    value = JSON.parse(raw as string) as PolicyRecord;
  } catch {
    value = undefined;
  }
  if (value && typeof value === 'object' && wellFormed(value)) return value;
  throw new Failure('unavailable');
}
function save(db: DatabaseSync, configuration: PoolConfiguration, record: PolicyRecord): void {
  db.prepare('UPDATE admission_settings SET configuration_json=?,capacity_policy_json=? WHERE id=1').run(
    encodeJson(configuration, 65_536),
    encodeJson(record, 65_536),
  );
}
function idle(db: DatabaseSync): boolean {
  return Number(db.prepare('SELECT count(*) AS n FROM reservations WHERE charged=1').get()?.n) === 0;
}
/**
 * Startup configuration: the installed policy is the baseline; a live CPU/memory pool adopted for
 * the same installed capacity fields is reapplied, otherwise the record restarts from the baseline.
 */
export function configureWithPolicy(db: DatabaseSync, configuration: PoolConfiguration, now: number): void {
  const row = db.prepare('SELECT capacity_policy_json FROM admission_settings WHERE id=1').get();
  const record = reconcileBaseline(storedRecord(row?.capacity_policy_json), configuration, now);
  save(db, effectiveConfiguration(configuration, record), record);
}
/** One immediate transaction: decide an optional request, adopt a pending one when idle, persist. */
export function capacityPolicyCommand(
  db: DatabaseSync,
  request: Extract<AdmissionCommand, { kind: 'capacityPolicy' }>,
): CapacityPolicyValue {
  const row = db
    .prepare('SELECT configuration_json,observation_json,capacity_policy_json FROM admission_settings WHERE id=1')
    .get();
  if (typeof row?.configuration_json !== 'string') throw new Failure('invalid_input');
  const configuration = JSON.parse(row.configuration_json) as PoolConfiguration;
  let record = storedRecord(row.capacity_policy_json);
  if (!record) throw new Failure('unavailable');
  const free = idle(db);
  let requestId: string | undefined;
  if (request.request) {
    const limit = policyLimit(storedObservation(row.observation_json), configuration, request.now);
    try {
      record = decideChange(record, request.request, { configuration, limit, idle: free, now: request.now }).record;
    } catch (error) {
      if (error instanceof PolicyConflict) throw new Failure('conflict');
      throw error;
    }
    requestId = request.request.requestId;
  }
  record = adoptPending(record, free, request.now);
  const next = effectiveConfiguration(configuration, record);
  save(db, next, record);
  const receipt = requestId === undefined ? undefined : record.receipts.find((item) => item.requestId === requestId);
  return {
    policy: policyStatus(record),
    configuration: next,
    pending: hasPending(record),
    ...(receipt ? { receipt: publicReceipt(receipt) } : {}),
  };
}
