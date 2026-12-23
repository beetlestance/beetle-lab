// What saving a lower CPU or memory value will do, said before the save.
import type { InstallationStatus } from '@beetle/contracts/api';
import type { SettingsData } from './intents.js';
import type { Built } from './patch.js';
import { cpuText } from './runtime-pool.js';

type Amounts = { cpuMillis?: number | undefined; memoryBytes?: number | undefined };
const keys = ['cpuMillis', 'memoryBytes'] as const;
/** The status read lists this many queued reservations at most. */
const LISTED = 128;

const memoryText = (bytes: number) =>
  bytes < 1024 ** 3 ? `${Math.round(bytes / 1024 ** 2)} MiB` : `${Math.round((bytes / 1024 ** 3) * 100) / 100} GiB`;

export function smallestText(smallest: { cpuMillis: number; memoryBytes: number }): string {
  return `${cpuText(smallest.cpuMillis)} CPUs and ${memoryText(smallest.memoryBytes)}`;
}

function cancelledText(next: Amounts, saved: Required<Amounts>, status: InstallationStatus | undefined): string {
  const queued = status?.pool.queuedReservations;
  if (!queued) return 'Saving cancels queued runs that reserved more than this. Running runs finish.';
  const count = queued.filter(
    (run) =>
      keys.every((key) => run[key] <= saved[key]!) &&
      keys.some((key) => next[key] !== undefined && run[key] > next[key]),
  ).length;
  const more = queued.length >= LISTED;
  if (count === 0 && !more)
    return 'No queued run or export reserved more than this now. Any queued before you save is cancelled.';
  const noun = count === 1 && !more ? 'queued run or export that' : 'queued runs or exports that';
  return `Saving cancels ${more ? 'at least ' : ''}${count} ${noun} reserved more than this. Running runs finish.`;
}

/** The shared pool: `next` holds only the values being changed. */
export function poolNotice(next: Amounts, saved: Required<Amounts>, status: InstallationStatus | undefined) {
  const smallest = status?.pool.policy?.smallestRun;
  const tooSmall = smallest && keys.some((key) => next[key] !== undefined && next[key] < smallest[key]!);
  if (tooSmall)
    return `The smallest run an engine accepts needs ${smallestText(smallest)}. A lower value is not saved.`;
  const lowers = keys.some((key) => next[key] !== undefined && next[key] < saved[key]!);
  return lowers ? cancelledText(next, saved, status) : undefined;
}

/** The notice for an unsaved draft at any level. */
export function draftNotice(data: SettingsData, built: Built, status: InstallationStatus | undefined) {
  if (!built.patch) return undefined;
  if ('values' in data)
    return 'pool' in built.patch ? poolNotice(built.patch.pool!, data.values.pool, status) : undefined;
  if (data.scope.kind !== 'organization' || !('capacity' in built.patch)) return undefined;
  const next = built.patch.capacity as Amounts;
  const lowers = keys.some((key) => {
    const now = data.effective.capacity?.[key].value;
    return next[key] != null && now != null && next[key] < now;
  });
  return lowers ? 'Saving cancels this organisation’s queued runs that reserved more. Running runs finish.' : undefined;
}
