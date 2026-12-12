import type { InstallationStatus } from '@beetle/contracts/api';
import './storage-slow.css';

/**
 * The backend's metadata p99 above this reads as slow storage. Local SSDs stay in the tens of
 * milliseconds; 500 ms is a disk an order of magnitude slower, close to where startup and
 * migrations ran out of time before decision 041 (docs/evidence/slow-storage-acfd88df.md).
 */
export const STORAGE_SLOW_P99_MS = 500;

/** "Storage is slow (p99 N ms)", or undefined while storage is fast or unmeasured. */
export function storageSlowText(status: InstallationStatus | undefined): string | undefined {
  const p99 = status?.storageLatency?.metadata.p99Ms;
  return p99 != null && p99 >= STORAGE_SLOW_P99_MS ? `Storage is slow (p99 ${p99} ms)` : undefined;
}

/** Diagnostics only: slow storage never marks an engine unavailable. */
export function StorageSlowNotice({ status }: { status: InstallationStatus | undefined }) {
  const text = storageSlowText(status);
  if (!text) return null;
  return (
    <div className="storage-slow" role="status">
      <p>
        <strong>{text}</strong>
        <span>
          Saving runs and settings is taking longer than it should. Check the disk that holds Beetle&apos;s data; a
          network share or a throttled cloud disk is the usual cause.
        </span>
      </p>
    </div>
  );
}
