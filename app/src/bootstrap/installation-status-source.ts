import { getInstallationStatus } from '../application/installation-status/index.js';
import type { AgentStatusView, InstallationStatusReader } from '../ports/installation-status.js';
import type { Metadata } from '../adapters/outbound/sqlite/index.js';
import { fileStall } from './storage-health.js';
import type { ObjectStoreHealth } from './object-store-health.js';
import type { DataRootHealth } from './data-root-health.js';

/** Health monitors the status read consults; each is absent when not opened. */
export interface StatusMonitors {
  readonly objectStore?: Pick<ObjectStoreHealth, 'status'> | undefined;
  readonly dataRoot?: () => Pick<DataRootHealth, 'sample' | 'level'> | undefined;
}

/** The one reader behind `getInstallationStatus`, shared by its route and telemetry export. */
export function statusReader(store: Metadata, monitors: StatusMonitors = {}): InstallationStatusReader {
  const { objectStore, dataRoot } = monitors;
  return {
    ...store.installationStatus,
    storageLatency: () => store.storageLatency(),
    storageStall: () => (fileStall() === null ? null : 'storage_stalled'),
    ...(objectStore ? { storeStatus: () => objectStore.status() } : {}),
    ...(dataRoot
      ? { dataRoot: () => dataRoot()?.sample() ?? null, storageLow: () => dataRoot()?.level() ?? null }
      : {}),
  };
}
/** The same validated snapshot the route returns, read in process; it never contacts the agent. */
export function installationStatusSource(
  store: Metadata,
  agent: () => AgentStatusView | null,
  monitors: StatusMonitors = {},
) {
  const reader = statusReader(store, monitors);
  return () => getInstallationStatus({ reader, agent: agent(), nowMs: Date.now() });
}
