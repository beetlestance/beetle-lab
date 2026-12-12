import { Banner } from '../../components/Banner.js';
import { useStorageStalled } from './watch.js';

/** Shown while the backend refuses new work for a storage stall; it leaves once storage recovers. */
export function StorageStallBanner() {
  if (!useStorageStalled()) return null;
  return (
    <Banner
      tone="warning"
      className="storage-stall-banner"
      title="Storage is stalled; new runs are paused until it recovers"
    >
      A disk operation has stopped responding. Running work continues, and you can still read results and cancel. New
      runs, exports and uploads start again on their own once the disk answers.
    </Banner>
  );
}
