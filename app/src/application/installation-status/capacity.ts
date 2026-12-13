import { validateApi } from '@beetle/contracts/api';
import type { InstallationCapacity, InstallationStatus } from '@beetle/contracts/api';
import { requireRule } from '../../domain/namespaces/index.js';

type Reason = InstallationCapacity['reason'];

function refusal(status: InstallationStatus, upgradePending: boolean): Reason {
  if (upgradePending) return 'upgrade_pending';
  if (status.storageStall === 'storage_stalled') return 'storage_stalled';
  return status.agent.state === 'ready' ? null : 'agent_unavailable';
}
/** Free only with a ready agent, a known effective slot count above use and nothing queued. */
function slots(status: InstallationStatus): InstallationCapacity['slots'] {
  const effective = status.pool.slots.effective;
  if (status.agent.state !== 'ready' || effective === null) return 'unknown';
  return status.pool.slots.used < effective && status.pool.queuedRuns === 0 ? 'free' : 'full';
}

/**
 * The unauthenticated projection of one installation status read (decision 047): three closed
 * enums, never an identifier, count, timestamp or measured value.
 */
export function installationCapacity(status: InstallationStatus, upgradePending: boolean): InstallationCapacity {
  const reason = refusal(status, upgradePending);
  const result = validateApi('InstallationCapacity', { accepting: reason === null, reason, slots: slots(status) });
  requireRule(result.ok);
  return result.value as InstallationCapacity;
}
