/**
 * Decision 071: the pre-checks an upgrade would otherwise fail on, as pure rules shared by the
 * backend's `getUpgradeStatus` (before anything stops) and `setup upgrade prepare` (before the
 * sealed copy). No clock, file, database or transport here.
 */

/** Fixed part of the free-space margin: room for database growth while the copy is migrated. */
export const UPGRADE_SPACE_MARGIN_MIN_BYTES = 256 * 1024 ** 2;
/** Proportional part of the margin, in tenths of the copy: 10 %. */
export const UPGRADE_SPACE_MARGIN_TENTHS = 1;

/**
 * Bytes the safe copy needs free: the copy itself plus a margin of 10 % of it, at least 256 MiB.
 * The copy goes beside the data root on the same volume, so the root stays and the copy is new.
 */
export function upgradeSpaceRequired(copyBytes: number): number {
  if (!Number.isSafeInteger(copyBytes) || copyBytes < 0) throw new RangeError('copy bytes');
  const margin = Math.max(UPGRADE_SPACE_MARGIN_MIN_BYTES, Math.ceil((copyBytes * UPGRADE_SPACE_MARGIN_TENTHS) / 10));
  return copyBytes + margin;
}

export type PreCheckOutcome = 'pass' | 'refused' | 'unknown';
export interface SpaceCheck {
  readonly outcome: PreCheckOutcome;
  readonly code: 'insufficient_space' | null;
  readonly requiredBytes: number;
}
/** Free space against the copy with its margin; unknown free space never passes. */
export function spaceCheck(copyBytes: number, freeBytes: number | null): SpaceCheck {
  const requiredBytes = upgradeSpaceRequired(copyBytes);
  if (freeBytes === null) return { outcome: 'unknown', code: null, requiredBytes };
  return freeBytes >= requiredBytes
    ? { outcome: 'pass', code: null, requiredBytes }
    : { outcome: 'refused', code: 'insufficient_space', requiredBytes };
}

/**
 * How the upgrade's metadata step will run (decision 067): SQLite rides in the sealed copy, a
 * PostgreSQL user with `CREATE` on the database gets a schema copy, any other migrates in place.
 */
export type MetadataUpgradePath = 'sealed_copy' | 'schema_copy' | 'in_place';
export interface MetadataCheck {
  readonly outcome: Exclude<PreCheckOutcome, 'refused'>;
  readonly path: MetadataUpgradePath | null;
  /** `operator_backup`: a rollback cannot return the metadata; the operator's database backup does. */
  readonly rollback: 'automatic' | 'operator_backup' | null;
}
/** Neither path refuses; in place only moves the way back to the operator's own backup. */
export function metadataCheck(path: MetadataUpgradePath | null): MetadataCheck {
  if (path === null) return { outcome: 'unknown', path: null, rollback: null };
  return { outcome: 'pass', path, rollback: path === 'in_place' ? 'operator_backup' : 'automatic' };
}
