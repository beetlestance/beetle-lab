import { encodeJson } from '@beetle/contracts';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { check } from '../src/capture.js';
import { ProvisionError } from '../types.js';

const MiB = 1_048_576;
/** Decision 036: computed per-run caps are rounded to these steps and never go below one. */
export const SHARE_STEP = Object.freeze({ cpuMillis: 250, memoryBytes: 64 * MiB });
/** The shipped control containers' hard caps (frontend, backend, agent), kept out of the share. */
export const SHIPPED_CONTROL_RESERVE = Object.freeze({ cpuMillis: 2100, memoryBytes: 576 * MiB });

export interface DaemonTotals {
  readonly cpuMillis: number;
  readonly memoryBytes: number;
}
type ShareKey = keyof DaemonTotals;
const keys: readonly ShareKey[] = ['cpuMillis', 'memoryBytes'];

/**
 * The machine share Beetle may use, the way Docker sizes a container: the daemon's
 * totals less the larger of the installed and shipped control reserve and the headroom,
 * rounded down to whole steps. Null when the machine cannot hold one step.
 */
export function machineShare(
  daemon: DaemonTotals,
  policy: Pick<ProvisionRequest['agentPolicy'], 'controlReserve' | 'headroom'>,
): DaemonTotals | null {
  const share = { cpuMillis: 0, memoryBytes: 0 };
  for (const key of keys) {
    const reserve = Math.max(policy.controlReserve[key], SHIPPED_CONTROL_RESERVE[key]) + policy.headroom[key];
    share[key] = Math.floor((daemon[key] - reserve) / SHARE_STEP[key]) * SHARE_STEP[key];
    if (!Number.isSafeInteger(share[key]) || share[key] < SHARE_STEP[key]) return null;
  }
  return share;
}

const positive = (value: unknown, limit: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= limit;

/** One read-only Docker `GET /info`: the CPU count and memory the daemon's VM or host has. */
export async function measureDaemon(context: ProvisionContext): Promise<DaemonTotals> {
  check(context);
  const reply = await context.docker.request({
    method: 'GET',
    path: '/v1.47/info',
    deadline: context.deadline,
    signal: context.signal,
  });
  check(context);
  try {
    if (!reply.ok || reply.status !== 200) throw new Error('Docker info unavailable');
    const info = JSON.parse(encodeJson(reply.body, 1_048_576)) as { NCPU?: unknown; MemTotal?: unknown };
    const limit = Math.floor(Number.MAX_SAFE_INTEGER / 256);
    if (!positive(info.NCPU, Math.floor(limit / 1000)) || !positive(info.MemTotal, limit))
      throw new Error('Docker info has no totals');
    return Object.freeze({ cpuMillis: info.NCPU * 1000, memoryBytes: info.MemTotal });
  } catch (cause) {
    throw new ProvisionError('inspection', { cause });
  }
}
