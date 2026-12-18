import { reasons, states } from '../parity/failure.js';
const waiting = ['backend_queue', 'agent_admission', 'not_waiting'];
// contracts/api/v2/installation-status.schema.json RunQueueStatus.capacityBlockReason.
const blocks = [
  'capacity_unknown',
  'profile_unavailable',
  'per_run_ceiling',
  'budget_unavailable',
  'staging_unavailable',
  'storage_unavailable',
  'ownership_unknown',
  'isolated',
  'same_target',
  'organization_capacity',
  'output_unavailable',
  'disk_unavailable',
  'retention_capacity',
  'earlier_run',
  'host_busy',
  'clock_rollback',
  'cpu_unavailable',
];
type Facts = { state: string; reason: string | null; waiting: string; capacityBlockReason: string | null };
function object(input: unknown): Record<string, unknown> | null {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
}
const member = (allowed: readonly string[], value: unknown): value is string =>
  typeof value === 'string' && allowed.includes(value);
const optional = (allowed: readonly string[], value: unknown) => value === null || member(allowed, value);
/**
 * Where a parallel run stood when its settlement wait ended (parallel/observe.ts stalled()).
 * Only the four closed enums pass, and only when every one is a declared member; timestamps,
 * identities and any other value are refused, so one unexpected field yields null.
 */
function stalledFacts(input: unknown): Facts | null {
  const row = object(input);
  if (
    !row ||
    !member(states, row.state) ||
    !optional(reasons, row.reason) ||
    !member(waiting, row.waiting) ||
    !optional(blocks, row.capacityBlockReason)
  )
    return null;
  return {
    state: row.state,
    reason: row.reason as string | null,
    waiting: row.waiting,
    capacityBlockReason: row.capacityBlockReason as string | null,
  };
}
/** parallel-* failures only: the first and second runs' stalled state, each null when absent or invalid. */
export function publicStalled(id: string, results: Record<string, unknown>) {
  if (!id.startsWith('parallel-')) return null;
  const first = stalledFacts(results.firstStalled);
  const second = stalledFacts(results.secondStalled);
  return first || second ? { first, second } : null;
}
