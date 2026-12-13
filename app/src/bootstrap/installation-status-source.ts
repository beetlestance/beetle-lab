import { getInstallationStatus } from '../application/installation-status/index.js';
import type { AgentStatusView, InstallationStatusReader } from '../ports/installation-status.js';
import type { Metadata } from '../adapters/outbound/sqlite/index.js';
import { fileStall } from './storage-health.js';
import type { ObjectStoreHealth } from './object-store-health.js';

/** The one reader behind `getInstallationStatus`, shared by its route and telemetry export. */
export function statusReader(
  store: Metadata,
  objectStore?: Pick<ObjectStoreHealth, 'status'>,
): InstallationStatusReader {
  return {
    ...store.installationStatus,
    storageLatency: () => store.storageLatency(),
    storageStall: () => (fileStall() === null ? null : 'storage_stalled'),
    ...(objectStore ? { storeStatus: () => objectStore.status() } : {}),
  };
}
/** The same validated snapshot the route returns, read in process; it never contacts the agent. */
export function installationStatusSource(
  store: Metadata,
  agent: () => AgentStatusView | null,
  objectStore?: Pick<ObjectStoreHealth, 'status'>,
) {
  const reader = statusReader(store, objectStore);
  return () => getInstallationStatus({ reader, agent: agent(), nowMs: Date.now() });
}
