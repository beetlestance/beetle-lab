import type { AttemptSnapshot } from '@beetle/contracts';
import type { Scope } from '../admission/index.js';
import type { DriveProgress } from '../installation/index.js';

export type AdmissionWait = NonNullable<AttemptSnapshot['admissionWait']>;

/** Agent deferral reasons as the public wait vocabulary; unlisted reasons keep the last wait. */
const waits: Readonly<Record<string, AdmissionWait>> = {
  capacity_unknown: 'capacity_unknown',
  clock_rollback: 'clock_rollback',
  concurrency: 'concurrency',
  isolated: 'isolated',
  fifo_predecessor: 'earlier_attempt',
  promoted_predecessor: 'earlier_attempt',
  scan_window: 'earlier_attempt',
  pending_full: 'earlier_attempt',
  retention_capacity: 'retention_capacity',
  budget_unavailable: 'budget_unavailable',
  cpu_unavailable: 'cpu_unavailable',
  output_unavailable: 'output_unavailable',
  staging_busy: 'staging_unavailable',
  disk_unavailable: 'disk_unavailable',
  engine_image_missing: 'engine_image_missing',
  idle_unknown: 'host_busy',
  runtime_busy: 'host_busy',
  thermal_unknown: 'host_busy',
  thermal_busy: 'host_busy',
};
const LIMIT = 1024;

function identity(key: Pick<Scope, 'organizationId' | 'workspaceId' | 'attemptId'>): string {
  return `${key.organizationId}/${key.workspaceId}/${key.attemptId}`;
}

/**
 * Advisory memory of why each offered attempt last waited in admission. It is never journaled,
 * grants nothing, and is lost on restart until the next scheduler pass defers again.
 */
export class AdmissionWaits {
  private readonly waits = new Map<string, AdmissionWait>();
  private readonly logged = new Map<string, string>();
  constructor(private readonly write: (line: string) => void = (line) => process.stderr.write(line)) {}

  /** Bound so the scheduler may hold it as a plain callback. */
  readonly record = (key: Scope, progress: DriveProgress): void => {
    const id = identity(key);
    if (progress.kind !== 'deferred') {
      this.waits.delete(id);
      this.logged.delete(id);
      return;
    }
    this.log(id, key.attemptId, progress.reason);
    const wait = Object.hasOwn(waits, progress.reason) ? waits[progress.reason] : undefined;
    if (wait === undefined) return;
    this.waits.delete(id);
    // Oldest entries leave first; an evicted attempt reports no wait until it defers again.
    if (this.waits.size >= LIMIT) this.waits.delete(this.waits.keys().next().value!);
    this.waits.set(id, wait);
  };

  /** One line when an attempt's deferral reason changes, so a run that waits can be explained afterwards. */
  private log(id: string, attemptId: string, reason: string): void {
    if (this.logged.get(id) === reason) return;
    if (this.logged.size >= LIMIT) this.logged.delete(this.logged.keys().next().value!);
    this.logged.set(id, reason);
    this.write(`${JSON.stringify({ component: 'scheduler', event: 'admission_deferred', attemptId, reason })}\n`);
  }

  /** Adds the wait only to an offered attempt that admission has not charged or refused. */
  annotate(snapshot: AttemptSnapshot): AttemptSnapshot {
    const wait = this.waits.get(identity(snapshot));
    if (wait === undefined) return snapshot;
    if (snapshot.state !== 'offered' || (snapshot.admission !== undefined && snapshot.admission.state !== 'queued')) {
      this.waits.delete(identity(snapshot));
      return snapshot;
    }
    return { ...snapshot, admissionWait: wait };
  }
}
