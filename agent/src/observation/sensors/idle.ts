/** Idle is measured from the host CPU busy share the observer already reads from procfs. */
export const IDLE_SOURCE = 'procfs-cpu';
/** Busy at or above this share of the daemon's CPUs; Beetle Lab's own runs count as busy. */
export const IDLE_BUSY_SHARE = 0.25;
/** Consecutive measured samples below the share before the host counts as idle. */
export const IDLE_SAMPLES = 3;

export interface IdleReading {
  readonly source: string;
  readonly observedAt: number;
  /** True after three quiet samples, false while any of the last three was busy, null when unmeasured. */
  readonly value: boolean | null;
}

/**
 * Turns successive host CPU readings into an idle reading. A sample without a CPU reading
 * (procfs missing, unreadable or not describing the daemon host) publishes null and restarts
 * the count, so unknown never becomes idle.
 */
export class IdleTracker {
  private recent: boolean[] = [];

  update(daemonCpuMillis: number, cpuUsedMillis: number | undefined, observedAt: number): IdleReading {
    const measured =
      cpuUsedMillis !== undefined &&
      Number.isSafeInteger(cpuUsedMillis) &&
      cpuUsedMillis >= 0 &&
      Number.isSafeInteger(daemonCpuMillis) &&
      daemonCpuMillis > 0;
    if (!measured) {
      this.reset();
      return { source: IDLE_SOURCE, observedAt, value: null };
    }
    this.recent = [...this.recent, cpuUsedMillis >= daemonCpuMillis * IDLE_BUSY_SHARE].slice(-IDLE_SAMPLES);
    const value = this.recent.includes(true) ? false : this.recent.length >= IDLE_SAMPLES ? true : null;
    return { source: IDLE_SOURCE, observedAt, value };
  }
  reset(): void {
    this.recent = [];
  }
}
