/**
 * The one way to change the CPU and memory runs may use together, up or down, for the Settings page and
 * the MCP server alike: raise the agent's pool first if the values do not fit it, then save the pool.
 * Lowering only saves it, which limits dispatch at once.
 */
import type { ApiClient, ApiClientFailure } from '../client/types.js';
import type { InstallationSettings, InstallationStatus, RuntimePoolReceipt } from '../generated/types.js';

export interface PoolAmounts {
  readonly cpuMillis: number;
  readonly memoryBytes: number;
}
export type CapacityOutcome =
  | { kind: 'applied'; pool: PoolAmounts }
  | { kind: 'receipt'; receipt: RuntimePoolReceipt }
  | { kind: 'failed'; failure: ApiClientFailure; step: 'agent' | 'settings' };

export interface CapacityChange {
  readonly api: ApiClient;
  /** The installation settings as just read; the save is refused if they have changed since. */
  readonly settings: Pick<InstallationSettings, 'version' | 'values'>;
  /** `pool.policy` of the installation status as just read. */
  readonly policy: Pick<NonNullable<InstallationStatus['pool']['policy']>, 'version' | 'adopted'>;
  readonly pool: PoolAmounts;
  /** One ID per intent and step, so an unknown outcome replays the same request. */
  requestId(step: string): string;
}

const unreached: ApiClientFailure = { kind: 'transport' };
const lost = () => ({ ok: false as const, error: unreached });

/** Raises the agent's runtime pool when the new values do not fit it; null when nothing stops the save. */
async function grow({ api, policy, pool, requestId }: CapacityChange): Promise<CapacityOutcome | null> {
  const { adopted, version } = policy;
  if (pool.cpuMillis <= adopted.cpuMillis && pool.memoryBytes <= adopted.memoryBytes) return null;
  const wanted = {
    cpuMillis: Math.max(pool.cpuMillis, adopted.cpuMillis),
    memoryBytes: Math.max(pool.memoryBytes, adopted.memoryBytes),
  };
  const body = {
    scope: { kind: 'installation' as const },
    requestId: requestId(`agent:${version}`),
    expectedVersion: version,
    pool: wanted,
  };
  const reply = await api.requestRuntimePool({ body }).catch(lost);
  if (!reply.ok) return { kind: 'failed', failure: reply.error, step: 'agent' };
  const { receipt } = reply.value;
  return receipt.state === 'adopted' ? null : { kind: 'receipt', receipt };
}

async function save({ api, settings, pool, requestId }: CapacityChange): Promise<CapacityOutcome> {
  const applied: CapacityOutcome = { kind: 'applied', pool };
  const saved = settings.values.pool;
  if (pool.cpuMillis === saved.cpuMillis && pool.memoryBytes === saved.memoryBytes) return applied;
  const body = {
    scope: { kind: 'installation' as const },
    requestId: requestId(`settings:${settings.version}`),
    expectedVersion: settings.version,
    schemaVersion: 2 as const,
    patch: { pool: { ...saved, cpuMillis: pool.cpuMillis, memoryBytes: pool.memoryBytes } },
  };
  // The backend itself waits once for its next reading of a pool the agent has just adopted.
  const reply = await api.patchInstallationSettings({ body }).catch(lost);
  return reply.ok ? applied : { kind: 'failed', failure: reply.error, step: 'settings' };
}

export async function applyCapacity(change: CapacityChange): Promise<CapacityOutcome> {
  return (await grow(change)) ?? save(change);
}

/** A queued group of one size, as `InstallationStatus.pool.queuedReservations` lists it. */
export interface QueuedSize {
  readonly budget: Readonly<Record<(typeof sizeKeys)[number], number>>;
  readonly count: number;
}
const sizeKeys = ['cpuMillis', 'memoryBytes', 'pids', 'timeoutMs', 'outputBytes'] as const;

/**
 * How many queued runs and exports new limits would cancel. The status read lists only work that
 * fits today's limits, so whatever exceeds a new value is cancelled by saving it.
 */
export function queuedOutgrown(
  queued: readonly QueuedSize[],
  next: Partial<Record<(typeof sizeKeys)[number], number | undefined>>,
): number {
  return queued
    .filter(({ budget }) => sizeKeys.some((key) => budget[key] > (next[key] ?? Infinity)))
    .reduce((total, group) => total + group.count, 0);
}
