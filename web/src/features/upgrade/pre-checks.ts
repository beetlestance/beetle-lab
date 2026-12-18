import type { UpgradeStatus } from '@beetle/contracts/api';
import { compareVersions } from '../release-notice/index.js';
import type { FloorStatus } from '../release-notice/index.js';
import { size } from './model.js';

/**
 * Decision 071: the checks an upgrade would otherwise fail on, before anything stops. The backend
 * reports free space and the metadata path (`status.preChecks`); the release floor compares the
 * installed release with the floor a newer release declares, which only the browser can read.
 */
export type Outcome = 'pass' | 'refused' | 'unknown' | 'warning';
export interface PreCheck {
  readonly id: 'floor' | 'space' | 'metadata';
  readonly label: string;
  readonly outcome: Outcome;
  readonly text: string;
  /** The refusal `setup upgrade` would print, for a refused check only. */
  readonly code: string | null;
}
export interface FloorInput {
  readonly installed: string | null;
  /** A newer release this browser knows of, else null. */
  readonly target: string | null;
  readonly floor: string | null;
  readonly status: FloorStatus;
}

function unknownFloorText({ target, status }: FloorInput): string {
  if (!target)
    return 'No newer release is known here. A downloaded release names its oldest supported release in its notes.';
  if (status === 'reading') return `Reading the oldest release ${target} upgrades from…`;
  if (status === 'failed') return `Couldn’t read the oldest release ${target} upgrades from; see its release notes.`;
  return `Prepare upgrade reads the oldest release ${target} upgrades from.`;
}
/** Installed at or above the newer release's floor (decision 043); unknown never passes. */
export function floorCheck(input: FloorInput): PreCheck {
  const label = 'Release floor';
  const { installed, target, floor } = input;
  const order = installed && floor ? compareVersions(installed, floor) : null;
  if (!target || !floor || order === null)
    return { id: 'floor', label, outcome: 'unknown', text: unknownFloorText(input), code: null };
  if (order >= 0)
    return {
      id: 'floor',
      label,
      outcome: 'pass',
      text: `${target} upgrades in one step from ${floor} or later; this is ${installed}.`,
      code: null,
    };
  return {
    id: 'floor',
    label,
    outcome: 'refused',
    text: `${target} upgrades from ${floor} or later; this is ${installed}. Upgrade to ${floor} or later first.`,
    code: 'upgrade_blocked release_not_supported',
  };
}

type Checks = NonNullable<UpgradeStatus['preChecks']>;
/** Free space for the safe copy with its margin (10 %, at least 256 MiB). */
export function spaceCheck(space: Checks['space'], backup: UpgradeStatus['backup']): PreCheck {
  const label = 'Free space';
  const need = `The safe copy needs ${size(space.requiredBytes)} with its margin`;
  if (space.outcome === 'unknown' || backup.freeBytes.status !== 'measured')
    return {
      id: 'space',
      label,
      outcome: 'unknown',
      text: `${need}. Free disk space has not been reported.`,
      code: null,
    };
  const free = size(backup.freeBytes.value);
  if (space.outcome === 'pass')
    return { id: 'space', label, outcome: 'pass', text: `${need}; ${free} is free.`, code: null };
  return {
    id: 'space',
    label,
    outcome: 'refused',
    text: `${need}; only ${free} is free. Free space or grow the volume before you upgrade.`,
    code: 'upgrade_blocked insufficient_space',
  };
}

const metadataTexts = {
  sealed_copy: 'SQLite: the metadata is in the safe copy, so a rollback returns it.',
  schema_copy: 'PostgreSQL: the upgrade copies the metadata schema first, so a rollback returns it.',
  in_place:
    'PostgreSQL without CREATE on the database: the upgrade migrates the metadata in place and a rollback cannot return it. Back up the database first.',
} as const;
/** How the metadata step will run (decision 067); in place passes, but the way back is the operator's backup. */
export function metadataCheck(metadata: Checks['metadata']): PreCheck {
  const label = 'Metadata';
  if (metadata.path === null)
    return { id: 'metadata', label, outcome: 'unknown', text: 'The metadata store did not answer.', code: null };
  const outcome = metadata.rollback === 'operator_backup' ? 'warning' : 'pass';
  return { id: 'metadata', label, outcome, text: metadataTexts[metadata.path], code: null };
}

/** Every pre-check this screen can name, in the order the upgrade meets them. */
export function preChecks(status: UpgradeStatus, floor: FloorInput): PreCheck[] {
  const list = [floorCheck(floor)];
  if (status.preChecks)
    list.push(spaceCheck(status.preChecks.space, status.backup), metadataCheck(status.preChecks.metadata));
  return list;
}
