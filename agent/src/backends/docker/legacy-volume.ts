/**
 * Before the reporting engine, each run's live frames sat in a tmpfs volume named `<runtime>-live`.
 * New runs create none; the name stays only so the reaper and the no-task receipt still find and
 * remove one left by a run from an earlier release.
 */
export function mailboxVolumeName(name: string): string {
  return `${name}-live`;
}
