import { encodeJson } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { RuntimePoolReply, RuntimePoolRequest } from '@beetle/contracts/api';
import type { RuntimePoolAgent, RuntimePoolResult } from '../../ports/runtime-pool.js';
import type { SettingsReader } from '../../ports/settings-reader.js';
import { requireRule } from '../../domain/namespaces/index.js';
import { getSettings } from '../settings/index.js';
import { runtimePoolPolicy, runtimePoolReceipt } from './policy.js';
export { runtimePoolPolicy, runtimePoolReceipt } from './policy.js';

export interface RuntimePoolInput {
  readonly request: RuntimePoolRequest;
  readonly settings: SettingsReader;
  /** Null when this backend has no agent runtime. */
  readonly agent: RuntimePoolAgent | null;
}
/** A 409 from the agent is a reused requestId with a different body; anything else is unavailable. */
function failure(result: Exclude<RuntimePoolResult, { ok: true }>): never {
  const error = result.error;
  const status = 'status' in error ? error.status : undefined;
  requireRule(status !== 409, 'conflict');
  requireRule(false, 'capacity_unavailable');
}
/**
 * Ask the agent to change the CPU/memory pool it admits runs against. The installation's shared
 * pool settings must still fit, so a request below them is refused here before any agent call;
 * the agent decides everything else (version, measured limit, per-run ceilings, idle adoption).
 */
export async function requestRuntimePool(input: RuntimePoolInput): Promise<RuntimePoolReply> {
  const request = JSON.parse(encodeJson(input.request, 4096)) as RuntimePoolRequest;
  requireRule(validateApi('RuntimePoolRequest', request).ok);
  requireRule(input.agent !== null, 'capacity_unavailable');
  const settings = await getSettings({ kind: 'installation' }, input.settings);
  const pool = settings.values.pool;
  requireRule(
    request.pool.cpuMillis >= pool.cpuMillis && request.pool.memoryBytes >= pool.memoryBytes,
    'invalid_value',
  );
  const result = await input.agent.request({
    requestId: request.requestId.toLowerCase(),
    expectedVersion: request.expectedVersion,
    pool: { cpuMillis: request.pool.cpuMillis, memoryBytes: request.pool.memoryBytes },
  });
  if (!result.ok) failure(result);
  const reply = {
    scope: { kind: 'installation' as const },
    receipt: runtimePoolReceipt(result.value.receipt),
    policy: runtimePoolPolicy(result.value.status),
  };
  requireRule(validateApi('RuntimePoolReply', reply).ok);
  return reply;
}
