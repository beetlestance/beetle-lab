// What saving a lower limit will do, said before the save.
import type { InstallationStatus } from '@beetle/contracts/api';
import { queuedOutgrown } from '@beetle/contracts/api/caller';
import type { SettingsData } from './intents.js';
import type { Built } from './patch.js';
import { cpuText } from './runtime-pool.js';

type Limits = Partial<Record<'cpuMillis' | 'memoryBytes' | 'pids' | 'timeoutMs' | 'outputBytes', number | undefined>>;
type Amounts = Pick<Limits, 'cpuMillis' | 'memoryBytes'>;
const keys = ['cpuMillis', 'memoryBytes'] as const;
const limitKeys = [...keys, 'pids', 'timeoutMs', 'outputBytes'] as const;

const memoryText = (bytes: number) =>
  bytes < 1024 ** 3 ? `${Math.round(bytes / 1024 ** 2)} MiB` : `${Math.round((bytes / 1024 ** 3) * 100) / 100} GiB`;

export function smallestText(smallest: { cpuMillis: number; memoryBytes: number }): string {
  return `${cpuText(smallest.cpuMillis)} CPUs and ${memoryText(smallest.memoryBytes)}`;
}

/** The values a draft lowers, the smaller one where the pool and a ceiling both do. */
function lowered(changes: readonly (readonly [Limits, Limits])[]): Limits {
  const next: Limits = {};
  for (const [values, saved] of changes)
    for (const key of limitKeys) {
      const value = values[key];
      if (value !== undefined && saved[key] !== undefined && value < saved[key])
        next[key] = Math.min(value, next[key] ?? value);
    }
  return next;
}

function cancelledText(next: Limits, status: InstallationStatus | undefined): string | undefined {
  if (Object.keys(next).length === 0) return undefined;
  const queued = status?.pool.queuedReservations;
  if (!queued) return 'Saving cancels queued runs that were created with more than this. Running runs finish.';
  const count = queuedOutgrown(queued, next);
  if (count === 0) return 'No queued run or export needs more than this now. Any queued before you save is cancelled.';
  const noun = count === 1 ? 'queued run or export that was' : 'queued runs or exports that were';
  return `Saving cancels ${count} ${noun} created with more than this. Running runs finish.`;
}

function tooSmallText(next: Amounts, status: InstallationStatus | undefined): string | undefined {
  const smallest = status?.pool.policy?.smallestRun;
  if (!smallest || !keys.some((key) => next[key] !== undefined && next[key] < smallest[key])) return undefined;
  return `The smallest run an engine accepts needs ${smallestText(smallest)}. A lower value is not saved.`;
}

/** The shared pool: `next` holds only the values being changed. */
export function poolNotice(next: Amounts, saved: Required<Amounts>, status: InstallationStatus | undefined) {
  return tooSmallText(next, status) ?? cancelledText(lowered([[next, saved]]), status);
}

/** The notice for an unsaved draft at any level. */
export function draftNotice(data: SettingsData, built: Built, status: InstallationStatus | undefined) {
  if (!built.patch) return undefined;
  if ('values' in data) {
    const pool: Limits = 'pool' in built.patch ? built.patch.pool! : {};
    const ceilings: Limits = 'perRunCeilings' in built.patch ? built.patch.perRunCeilings! : {};
    const next = lowered([
      [pool, data.values.pool],
      [ceilings, data.values.perRunCeilings],
    ]);
    return tooSmallText(pool, status) ?? cancelledText(next, status);
  }
  if (data.scope.kind !== 'organization' || !('capacity' in built.patch)) return undefined;
  const next = built.patch.capacity as Amounts;
  const lowers = keys.some((key) => {
    const now = data.effective.capacity?.[key].value;
    return next[key] != null && now != null && next[key] < now;
  });
  return lowers ? 'Saving cancels this organisation’s queued runs that reserved more. Running runs finish.' : undefined;
}
