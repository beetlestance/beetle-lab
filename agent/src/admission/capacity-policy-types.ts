// Live CPU/memory pool policy shapes; dependency-free so `types.ts` can name them without a cycle.

/** CPU (millicores) and memory (bytes): the only pool fields a live policy change may set. */
export interface PolicyPool {
  cpuMillis: number;
  memoryBytes: number;
}
export interface CapacityPolicyChange {
  requestId: string;
  expectedVersion: number;
  pool: PolicyPool;
}
export type PolicyRefusal =
  'version_conflict' | 'capacity_unknown' | 'above_limit' | 'below_run_ceiling' | 'superseded' | 'baseline_changed';
export interface PolicyReceipt {
  requestId: string;
  version: number;
  pool: PolicyPool;
  state: 'pending' | 'adopted' | 'refused';
  reason?: PolicyRefusal;
  requestedAtMs: number;
  decidedAtMs?: number;
}
export interface StoredReceipt extends PolicyReceipt {
  /** SHA-256 of the canonical expected version and pool; a reused requestId must match it. */
  requestDigest: string;
}
/** Durable journal record; `baselineDigest` binds it to the installed capacity fields. */
export interface PolicyRecord {
  baselineDigest: string;
  baseline: PolicyPool;
  version: number;
  adopted: PolicyPool;
  receipts: StoredReceipt[];
}
export interface CapacityPolicyStatus {
  version: number;
  baseline: PolicyPool;
  adopted: PolicyPool;
  latest?: PolicyReceipt;
}
