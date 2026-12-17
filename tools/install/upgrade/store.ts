import { performance } from 'node:perf_hooks';
import { readS3InstallationMarker } from '../../../app/src/adapters/outbound/object-store/index.js';
import type { MarkerState, S3Seam } from '../../../app/src/adapters/outbound/object-store/index.js';
import { s3StoreConfig, StoreBindingError } from '../../../app/src/bootstrap/store-binding.js';
import { BindingChangedError, ProvisionError, UpgradeBlockedError } from '../types.js';
import type { Receipt } from '../src/receipt.js';

/** One marker read, retries included; never beyond the operation's deadline. */
const PREFLIGHT_TIMEOUT_MS = 10_000;

/**
 * Decision 044: before the leases and the fence, an installation bound to an S3 store must
 * reach it and find its own marker there, because the candidate backend refuses to serve
 * otherwise and the health check would only roll back. This setup container shares its network
 * namespace with the candidate (`candidate.ts`), so a store it reaches is one the candidate
 * reaches. A store that does not answer is `upgrade_blocked store_unreachable`; an answer
 * without this installation's marker is `binding_changed artefact_store`, as the backend's
 * own start would refuse. A local installation makes no call. An installation whose metadata
 * is in PostgreSQL refuses `upgrade_blocked metadata_store` first: its upgrade is plan P7.
 */
export async function refuseUnreachableStore(receipt: Receipt, deadline: number, seam?: S3Seam): Promise<void> {
  // Plan P7 upgrades a PostgreSQL metadata schema by copy; until then nothing is fenced or written.
  if (receipt.stores?.metadata) throw new UpgradeBlockedError(['metadata_store']);
  const binding = receipt.stores?.artefacts;
  if (!binding) return;
  const timeoutMs = Math.floor(Math.min(PREFLIGHT_TIMEOUT_MS, deadline - performance.now()));
  if (timeoutMs < 1) throw new ProvisionError('deadline');
  let marker: MarkerState;
  try {
    marker = await readS3InstallationMarker(s3StoreConfig(binding), { timeoutMs, ...(seam ? { seam } : {}) });
  } catch (cause) {
    // Transport, timeout, 5xx, throttling and 401/403 alike: the backend would stall on each.
    throw Object.assign(new UpgradeBlockedError(['store_unreachable']), { cause });
  }
  if (marker !== 'present')
    throw new BindingChangedError(['artefact_store'], { cause: new StoreBindingError('marker') });
}
