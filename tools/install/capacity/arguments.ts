import type { CapacityIncrease } from '@beetle/contracts/installation-generation';
import { requireInput } from '../src/capture.js';
import type { ProvisionContext } from '../types.js';
import { measureDaemon } from './share.js';
export const capacityFlags = ['--memory-mib', '--output-pool-mib', '--share'] as const;
/** `--share auto` is measured from Docker just before the operation (decision 036). */
export type CapacityTarget = CapacityIncrease | { readonly resource: 'share' };
/** Both maintenance adapters share one bounded capacity flag/amount decoder. */
export function capacityTarget(flag: unknown, value: unknown): CapacityTarget {
  if (flag === '--share') {
    requireInput(value === 'auto');
    return { resource: 'share' };
  }
  requireInput(flag === '--memory-mib' || flag === '--output-pool-mib');
  requireInput(typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value));
  const bytes = Number(value) * 1048576;
  requireInput(Number.isSafeInteger(bytes));
  return { resource: flag === '--memory-mib' ? 'memory' : 'outputPool', bytes };
}
/** A share target records the daemon totals it was measured from, so a replay can compare them. */
export async function resolveTarget(target: CapacityTarget, context: ProvisionContext): Promise<CapacityIncrease> {
  if ('bytes' in target || 'daemon' in target) return target;
  return { resource: 'share', daemon: await measureDaemon(context) };
}
