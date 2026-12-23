import type { ApiClientFailure, InstallationStatus, RuntimePoolReceipt } from '@beetle/contracts/api';

export type RuntimePoolPolicy = NonNullable<InstallationStatus['pool']['policy']>;
export interface PoolValues {
  cpuMillis: number;
  memoryBytes: number;
}

const GIB = 1024 ** 3;
/** "7.5" for 7.5 GiB; two decimals at most, trailing zeros dropped. */
export const gibText = (bytes: number) => String(Math.round((bytes / GIB) * 100) / 100);
/** "2.5" for 2500 millicores. */
export const cpuText = (millis: number) => String(Math.round(millis) / 1000);

const decimal = /^(0|[1-9][0-9]{0,5})(\.[0-9]{1,3})?$/;
/** Whole millicores from a CPU count with up to three decimals; anything else is undefined. */
export function parseCpus(text: string): number | undefined {
  if (!decimal.test(text.trim())) return undefined;
  const value = Math.round(Number(text.trim()) * 1000);
  return value > 0 ? value : undefined;
}
/** Whole bytes from GiB with up to three decimals; anything else is undefined. */
export function parseGib(text: string): number | undefined {
  if (!decimal.test(text.trim())) return undefined;
  const value = Math.round(Number(text.trim()) * GIB);
  return value > 0 ? value : undefined;
}

/** The measured daemon limit, or null when either side is not measured. */
export function measuredLimit(status: InstallationStatus | undefined): PoolValues | null {
  const limit = status?.pool.limit;
  if (!limit || limit.cpuMillis.status !== 'measured' || limit.memoryBytes.status !== 'measured') return null;
  return { cpuMillis: limit.cpuMillis.value, memoryBytes: limit.memoryBytes.value };
}

export const poolText = (pool: PoolValues) => `${cpuText(pool.cpuMillis)} CPUs and ${gibText(pool.memoryBytes)} GiB`;

const refusals: Readonly<Record<NonNullable<RuntimePoolReceipt['reason']>, string>> = {
  version_conflict:
    'The runtime pool changed since this page was read. Nothing changed; check the new value and try again.',
  capacity_unknown: 'The agent has no fresh Docker measurement to check this against. Nothing changed.',
  above_limit: 'That is more than this machine can give runs. Nothing changed.',
  below_run_ceiling: 'That is less than the smallest run an engine accepts. Nothing changed.',
  superseded: 'A newer runtime pool request replaced this one.',
  baseline_changed: 'The installed capacity changed, so this request was dropped.',
};

/** What one receipt means, in words. */
export function receiptText(receipt: RuntimePoolReceipt): string {
  if (receipt.state === 'adopted') return `Runs can now use up to ${poolText(receipt.pool)}.`;
  if (receipt.state === 'pending')
    return `Lowering to ${poolText(receipt.pool)} waits until no run is using capacity, then it applies by itself.`;
  return receipt.reason ? refusals[receipt.reason] : 'The agent refused this request. Nothing changed.';
}

/** What a refused request (no receipt) means, in words. */
export function failureText(failure: ApiClientFailure): string {
  switch ('protocol' in failure ? failure.protocol?.code : undefined) {
    case 'invalid_value':
      return 'That is below the shared pool saved in Settings. Lower the pool rows first. Nothing changed.';
    case 'conflict':
      return 'The runtime pool changed since this page was read. Nothing changed; reload and try again.';
    case 'upgrade_pending':
      return 'An upgrade is waiting. Capacity changes are refused until it finishes. Nothing changed.';
    case 'capacity_unavailable':
      return 'The agent could not be reached. Nothing changed.';
    default:
      return 'The request did not reach the agent. Nothing changed.';
  }
}

/** What a refused shared pool save means; the agent's pool may already have been raised. */
export function savedText(failure: ApiClientFailure): string {
  switch ('protocol' in failure ? failure.protocol?.code : undefined) {
    case 'conflict':
      return 'Settings changed since this page was read. The new value was not saved; check it and try again.';
    case 'invalid_value':
      return failure.protocol?.fields.some((field) => field.reason === 'below_smallest_run')
        ? 'That is less than the smallest run an engine accepts, so it was not saved.'
        : 'Settings did not accept that value, so it was not saved.';
    case 'capacity_unavailable':
      return 'The agent has not confirmed that much capacity, so it was not saved. Try again.';
    default:
      return 'The new value could not be confirmed as saved. Reload to see it.';
  }
}
