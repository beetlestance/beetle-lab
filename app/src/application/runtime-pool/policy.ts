import type { CapacityPolicyStatus } from '@beetle/contracts';
import type { RuntimePoolPolicy, RuntimePoolReceipt } from '@beetle/contracts/api';

type AgentReceipt = NonNullable<CapacityPolicyStatus['latest']>;
const iso = (ms: number) => new Date(ms).toISOString();
const values = (pool: { cpuMillis: number; memoryBytes: number }) => ({
  cpuMillis: pool.cpuMillis,
  memoryBytes: pool.memoryBytes,
});

/** Agent receipt (milliseconds, optional reason) as the public receipt (timestamps, explicit nulls). */
export function runtimePoolReceipt(receipt: AgentReceipt): RuntimePoolReceipt {
  return {
    requestId: receipt.requestId,
    version: receipt.version,
    pool: values(receipt.pool),
    state: receipt.state,
    reason: receipt.reason ?? null,
    requestedAt: iso(receipt.requestedAtMs),
    decidedAt: receipt.decidedAtMs === undefined ? null : iso(receipt.decidedAtMs),
  };
}
export function runtimePoolPolicy(status: CapacityPolicyStatus): RuntimePoolPolicy {
  return {
    version: status.version,
    installed: values(status.baseline),
    adopted: values(status.adopted),
    ...(status.smallestRun ? { smallestRun: values(status.smallestRun) } : {}),
    latest: status.latest ? runtimePoolReceipt(status.latest) : null,
  };
}
