/**
 * Storage target for the data volume (decision 042): the slowest durable commit at or under
 * 100 ms. At about 100 ms per fsync, queued Journal writes take seconds and approach the backend's
 * 5 s runner calls; a disk limited to 20 write IOPS measured p50 97 ms / p99 584 ms. Only a
 * warning: laptop and VM disks vary too much for a hard limit. Shared by `setup check-storage` and
 * the backend's storage check (decision 059).
 */
export const STORAGE_P99_TARGET_MS = 100;
export const STORAGE_COMMITS = 30;
/** Bounds one probe; a disk that needs longer is reported slow. */
export const STORAGE_BUDGET_MS = 4000;
/** Each commit writes 16 KiB, as the Journal and metadata workers do. */
export const STORAGE_COMMIT_BYTES = 16_384;
/** Prefix of a probe's temporary directory, removed when the probe ends. */
export const STORAGE_PROBE_PREFIX = '.storage-probe-';

export interface StorageReport {
  readonly commits: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly targetMs: typeof STORAGE_P99_TARGET_MS;
  readonly slow: boolean;
}

const rank = (sorted: readonly number[], fraction: number): number =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))] ?? 0;
const round = (value: number): number => Math.round(value * 10) / 10;

/** Nearest-rank percentiles; a probe cut short by its budget is always slow. */
export function storageReport(samples: readonly number[]): StorageReport {
  const sorted = [...samples].sort((a, b) => a - b);
  const p99Ms = round(rank(sorted, 0.99));
  return {
    commits: sorted.length,
    p50Ms: round(rank(sorted, 0.5)),
    p99Ms,
    targetMs: STORAGE_P99_TARGET_MS,
    slow: sorted.length < STORAGE_COMMITS || p99Ms > STORAGE_P99_TARGET_MS,
  };
}

/** The one-line JSON result of every `check-storage` command and the storage check reply. */
export function storageResult(report: StorageReport | undefined) {
  return report ? { status: 'storage_checked' as const, ...report } : { status: 'storage_unmeasured' as const };
}
