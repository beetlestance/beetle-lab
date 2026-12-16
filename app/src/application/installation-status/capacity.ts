import { validateApi } from '@beetle/contracts/api';
import type { InstallationCapacity, InstallationStatus } from '@beetle/contracts/api';
import { requireRule } from '../../domain/namespaces/index.js';

type Reason = InstallationCapacity['reason'];

/**
 * Decision 051: the admission order (`guardAdmission`, `/health/ready`), so the reason is the
 * refusal a new run meets first. A file stall is named before an unreachable store, as `/healthz`
 * does; the store comes from the same `storeStatus` the status read reports. Low space on the data
 * root (decision 053) sits between them.
 */
function refusal(status: InstallationStatus, upgradePending: boolean): Reason {
  if (upgradePending) return 'upgrade_pending';
  if (status.storageStall === 'storage_stalled') return 'storage_stalled';
  if (status.storageLow) return 'storage_low';
  if (status.storeStatus?.artefacts === 'unreachable') return 'object_store_unreachable';
  return status.agent.state === 'ready' ? null : 'agent_unavailable';
}
/** Free only with a ready agent, a known effective slot count above use and nothing queued. */
function slots(status: InstallationStatus): InstallationCapacity['slots'] {
  const effective = status.pool.slots.effective;
  if (status.agent.state !== 'ready' || effective === null) return 'unknown';
  return status.pool.slots.used < effective && status.pool.queuedRuns === 0 ? 'free' : 'full';
}

/**
 * The unauthenticated projection of one installation status read (decisions 047 and 051): three
 * closed enums, never an identifier, count, timestamp or measured value.
 */
export function installationCapacity(status: InstallationStatus, upgradePending: boolean): InstallationCapacity {
  const reason = refusal(status, upgradePending);
  const result = validateApi('InstallationCapacity', { accepting: reason === null, reason, slots: slots(status) });
  requireRule(result.ok);
  return result.value as InstallationCapacity;
}
