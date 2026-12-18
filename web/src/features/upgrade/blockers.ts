import type { UpgradeStatus } from '@beetle/contracts/api';
import { routes } from '../../app/routes.js';
import { size } from './model.js';

/**
 * Why an upgrade cannot go on yet. `wait`: unfinished work the drain waits for;
 * `fix`: the host step would refuse it (not enough space for the backup);
 * `check`: nothing says it fits (free space unknown), so the administrator checks first.
 */
export type BlockerKind = 'wait' | 'fix' | 'check';
export interface Blocker {
  readonly id: 'runs' | 'exports' | 'uploads' | 'removals' | 'space' | 'space_unknown';
  readonly kind: BlockerKind;
  readonly title: string;
  readonly detail: string;
  readonly link: { readonly to: string; readonly label: string };
}

const count = (value: number, one: string, many: string) => `${value.toLocaleString()} ${value === 1 ? one : many}`;
const workspaces = { to: routes.workspaces, label: 'Open workspaces' };

function workBlockers(work: UpgradeStatus['unfinished']): Blocker[] {
  const list: Blocker[] = [];
  if (work.runs)
    list.push({
      id: 'runs',
      kind: 'wait',
      title: `${count(work.runs, 'run', 'runs')} not finished`,
      detail: 'Let them finish or cancel them from the Runs page of their workspace.',
      link: workspaces,
    });
  if (work.exports)
    list.push({
      id: 'exports',
      kind: 'wait',
      title: `${count(work.exports, 'export', 'exports')} still writing`,
      detail: 'Wait for them or cancel them from the Exports page of their workspace.',
      link: workspaces,
    });
  if (work.uploads)
    list.push({
      id: 'uploads',
      kind: 'wait',
      title: `${count(work.uploads, 'unfinished upload', 'unfinished uploads')}`,
      detail: 'Uploads that never completed. Discard them below, or from the Inputs page of their workspace.',
      link: workspaces,
    });
  if (work.removals)
    list.push({
      id: 'removals',
      kind: 'wait',
      title: `${count(work.removals, 'removal', 'removals')} still freeing files`,
      detail: 'These finish on their own. Retention settings of each workspace show what is being removed.',
      link: workspaces,
    });
  return list;
}

/** Decision 071: the backend's space pre-check, with its margin, when it reports one. */
function checkedSpace(status: UpgradeStatus): Blocker | null {
  const { backup } = status;
  const space = status.preChecks!.space;
  if (space.outcome === 'pass') return null;
  if (space.outcome === 'unknown' || backup.freeBytes.status !== 'measured') return spaceBlocker(backup);
  return {
    id: 'space',
    kind: 'fix',
    title: 'Not enough space for the backup',
    detail: `The backup needs ${size(space.requiredBytes)} with its margin; only ${size(backup.freeBytes.value)} is free. Free disk on the host, or remove runs and inputs you no longer need.`,
    link: { to: routes.capacitySettings, label: 'Host disk' },
  };
}

function spaceBlocker(backup: UpgradeStatus['backup']): Blocker | null {
  if (backup.freeBytes.status !== 'measured')
    return {
      id: 'space_unknown',
      kind: 'check',
      title: 'Free disk space is unknown',
      detail: `The agent has not reported free space, so nothing says the backup (at least ${size(backup.atLeastBytes)}) fits. Check the agent, or the disk on the host.`,
      link: { to: routes.engines, label: 'Check the agent' },
    };
  if (backup.freeBytes.value >= backup.atLeastBytes) return null;
  return {
    id: 'space',
    kind: 'fix',
    title: 'Not enough space for the backup',
    detail: `The backup needs at least ${size(backup.atLeastBytes)}; only ${size(backup.freeBytes.value)} is free. Free disk on the host, or remove runs and inputs you no longer need.`,
    link: { to: routes.capacitySettings, label: 'Host disk' },
  };
}

/**
 * Every reason the upgrade cannot go on, in the order to resolve them. Before a drain
 * (phase open) unfinished work is not a reason: the drain waits for it.
 */
export function upgradeBlockers(status: UpgradeStatus): Blocker[] {
  if (status.phase !== 'open' && status.phase !== 'draining') return [];
  const space = status.preChecks ? checkedSpace(status) : spaceBlocker(status.backup);
  const work = status.phase === 'draining' ? workBlockers(status.unfinished) : [];
  return space ? [...work, space] : work;
}

/** The panel title for what blocks the upgrade, or null when nothing does. */
export function blockedTitle(blockers: readonly Blocker[]): string | null {
  if (blockers.some((blocker) => blocker.kind === 'wait')) return 'Draining for upgrade';
  if (blockers.some((blocker) => blocker.kind === 'fix')) return 'Upgrade blocked';
  if (blockers.length > 0) return 'Check before you upgrade';
  return null;
}
