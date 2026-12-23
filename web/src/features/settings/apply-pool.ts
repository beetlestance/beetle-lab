import type { ApiClient, ApiClientFailure, RuntimePoolReceipt } from '@beetle/contracts/api';
import { writeSettings } from './intents.js';
import type { Installation } from './patch.js';
import type { PoolValues, RuntimePoolPolicy } from './runtime-pool.js';

export type Outcome =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'applied'; pool: PoolValues }
  | { kind: 'receipt'; receipt: RuntimePoolReceipt }
  | { kind: 'failed'; failure: ApiClientFailure; step: 'agent' | 'settings' };

export interface PoolChange {
  api: ApiClient;
  data: Installation;
  policy: RuntimePoolPolicy;
  pool: PoolValues;
  /** One ID per intent and step, so an unknown outcome replays the same request. */
  requestId(step: string): string;
}

const unreached: ApiClientFailure = { kind: 'transport' };
/** Raises the agent's runtime pool when the new values do not fit it; null when nothing stops the save. */
async function grow({ api, policy, pool, requestId }: PoolChange): Promise<Outcome | null> {
  const { adopted, version } = policy;
  if (pool.cpuMillis <= adopted.cpuMillis && pool.memoryBytes <= adopted.memoryBytes) return null;
  const wanted = {
    cpuMillis: Math.max(pool.cpuMillis, adopted.cpuMillis),
    memoryBytes: Math.max(pool.memoryBytes, adopted.memoryBytes),
  };
  const reply = await api
    .requestRuntimePool({
      body: {
        scope: { kind: 'installation' },
        requestId: requestId(`agent:${version}`),
        expectedVersion: version,
        pool: wanted,
      },
    })
    .catch(() => ({ ok: false as const, error: unreached }));
  if (!reply.ok) return { kind: 'failed', failure: reply.error, step: 'agent' };
  const { receipt } = reply.value;
  return receipt.state === 'adopted' ? null : { kind: 'receipt', receipt };
}

async function save({ api, data, pool, requestId }: PoolChange): Promise<Outcome> {
  const applied: Outcome = { kind: 'applied', pool };
  const saved = data.values.pool;
  if (pool.cpuMillis === saved.cpuMillis && pool.memoryBytes === saved.memoryBytes) return applied;
  const id = requestId(`settings:${data.version}`);
  // The backend itself waits once for its next reading of a pool the agent has just adopted.
  const reply = await writeSettings(api, data, { pool: { ...saved, ...pool } }, id).catch(() => ({
    ok: false as const,
    error: unreached,
  }));
  return reply.ok ? applied : { kind: 'failed', failure: reply.error, step: 'settings' };
}

/** One action for the owner, raising or lowering: the agent's pool if needed, then the shared pool. */
export async function applyPool(change: PoolChange): Promise<Outcome> {
  return (await grow(change)) ?? save(change);
}
