import type { ApiClient } from '@beetle/contracts/api';
import { applyCapacity } from '@beetle/contracts/api/caller';
import type { CapacityOutcome } from '@beetle/contracts/api/caller';
import type { Installation } from './patch.js';
import type { PoolValues, RuntimePoolPolicy } from './runtime-pool.js';

export type Outcome = { kind: 'idle' } | { kind: 'sending' } | CapacityOutcome;

export interface PoolChange {
  api: ApiClient;
  data: Installation;
  policy: RuntimePoolPolicy;
  pool: PoolValues;
  /** One ID per intent and step, so an unknown outcome replays the same request. */
  requestId(step: string): string;
}

/** The same ordering the MCP server uses (contracts/src/api/caller/capacity.ts). */
export function applyPool({ data, ...change }: PoolChange): Promise<Outcome> {
  return applyCapacity({ ...change, settings: data });
}
