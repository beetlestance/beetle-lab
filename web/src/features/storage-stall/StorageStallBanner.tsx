import { Banner } from '../../components/Banner.js';
import { useArtefactStoreUnreachable, useStorageStalled } from './watch.js';

/** Shown while the backend refuses new work for a storage stall or an unreachable artefact store. */
export function StorageStallBanner() {
  const stalled = useStorageStalled();
  const unreachable = useArtefactStoreUnreachable();
  return (
    <>
      {stalled && <DiskStallBanner />}
      {unreachable && <ArtefactStoreBanner />}
    </>
  );
}
/** Decision 044: the bound S3-compatible store does not answer; it leaves once the store answers. */
function ArtefactStoreBanner() {
  return (
    <Banner
      tone="warning"
      className="storage-stall-banner"
      title="The artefact store is unreachable; new runs are paused until it answers"
    >
      Beetle cannot reach the S3-compatible store that holds run results and exports. Running work continues and its
      results wait safely until the store answers. Downloads and charts read from the store are unavailable until then;
      new runs and exports start again on their own.
    </Banner>
  );
}
function DiskStallBanner() {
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
