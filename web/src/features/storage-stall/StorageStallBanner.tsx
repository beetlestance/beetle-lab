import { Banner } from '../../components/Banner.js';
import { useArtefactStoreUnreachable, useStorageLow, useStorageStalled } from './watch.js';

/** Shown while the backend refuses new work for a storage stall, low space or an unreachable artefact store. */
export function StorageStallBanner() {
  const stalled = useStorageStalled();
  const low = useStorageLow();
  const unreachable = useArtefactStoreUnreachable();
  return (
    <>
      {stalled && <DiskStallBanner />}
      {low && <LowSpaceBanner />}
      {unreachable && <ArtefactStoreBanner />}
    </>
  );
}
/** Decision 053: the data volume is close to full; it leaves once space is freed. */
function LowSpaceBanner() {
  return (
    <Banner
      tone="warning"
      className="storage-stall-banner"
      title="Disk space is low; new runs are paused until space is freed"
    >
      The data volume has little free space left. Running work continues, and you can still read results, cancel and
      delete. Delete old runs or apply a retention policy to free space; new runs, exports and uploads start again on
      their own.
    </Banner>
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
