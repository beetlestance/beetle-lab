import { nativeDisk, pinDisk } from '../adapters/outbound/capacity/index.js';
import type { BackendDisk, DiskPort } from '../adapters/outbound/capacity/index.js';
import type { DataRootFacts } from '../ports/installation-status.js';

export interface DataRootTiming {
  /** Time between the end of one sample and the start of the next. */
  readonly periodMs: number;
  /** A sample older than this (a blocked or failed read) reads as unknown. */
  readonly staleAfterMs: number;
}
const TIMING: DataRootTiming = Object.freeze({ periodMs: 5000, staleAfterMs: 15_000 });
/** Decision 053: free space kept for metadata, collection and settlement of admitted work. */
export const METADATA_FLOOR_BYTES = 256 * 1024 * 1024;
/**
 * `reserve`: free space at or below the pool reserve plus the floor, so new work is refused.
 * `floor`: at or below the floor, so metadata-growing changes are refused as well.
 */
export type DataRootLevel = 'reserve' | 'floor';
type Disk = Pick<BackendDisk, 'sample' | 'close'>;
class Closed extends Error {}

/**
 * Decision 053: the backend's own view of free space under its data root, sampled on its own timer
 * so it never depends on the agent. One original sample at a time and no queue: a sample blocked on
 * the device holds its slot, and the last result ages into unknown. Unknown is never low.
 */
export class DataRootHealth {
  private last: { readonly facts: DataRootFacts; readonly atMs: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sampling: Promise<void> | undefined;
  private closed = false;
  private closing: Promise<void> | undefined;
  constructor(
    private readonly disk: Disk,
    /** The pool's free-space reserve (`backend-agent.json`); the reserve tier sits this far above the floor. */
    private readonly reserveBytes: number,
    private readonly timing: DataRootTiming = TIMING,
    private readonly now: () => number = () => performance.now(),
  ) {}
  start(): void {
    this.schedule(0);
  }
  /** The latest sample while it is fresh, else null. */
  sample(): DataRootFacts | null {
    const last = this.last;
    if (last === null) return null;
    const age = this.now() - last.atMs;
    return age >= 0 && age <= this.timing.staleAfterMs ? last.facts : null;
  }
  /** The tier the latest fresh sample is in; null while above both or unknown. */
  level(): DataRootLevel | null {
    const sample = this.sample();
    if (sample === null) return null;
    if (sample.availableBytes <= METADATA_FLOOR_BYTES) return 'floor';
    return sample.availableBytes <= this.reserveBytes + METADATA_FLOOR_BYTES ? 'reserve' : null;
  }
  /** Takes one sample now unless one is in flight, and resolves when the current one settles. */
  refresh(): Promise<void> {
    if (!this.sampling && !this.closed) {
      clearTimeout(this.timer);
      this.read();
    }
    return this.sampling ?? Promise.resolve();
  }
  /** Stops sampling, waits for the original sample and closes the pinned handle. */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.closing = (this.sampling ?? Promise.resolve()).then(() => this.disk.close());
    return this.closing;
  }
  private schedule(delayMs: number): void {
    if (this.closed || this.sampling) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.read(), delayMs);
    this.timer.unref();
  }
  private read(): void {
    this.timer = undefined;
    const startedAt = this.now();
    const check = () => {
      if (this.closed) throw new Closed();
    };
    this.sampling = this.disk
      .sample(check)
      .then(
        ({ total, available }) => {
          if (!this.closed)
            this.last = { facts: Object.freeze({ totalBytes: total, availableBytes: available }), atMs: startedAt };
        },
        () => {
          if (!this.closed) this.last = null;
        },
      )
      .finally(() => {
        this.sampling = undefined;
        this.schedule(this.timing.periodMs);
      });
  }
}

/**
 * Pins the data root (the same private-root checks as the capacity source) and starts sampling.
 * A root that fails the checks refuses, as the capacity source would.
 */
export async function openDataRootHealth(
  dataRoot: string,
  reserveBytes: number,
  options: { readonly port?: DiskPort; readonly timing?: DataRootTiming } = {},
): Promise<DataRootHealth> {
  if (!Number.isSafeInteger(reserveBytes) || reserveBytes < 0) throw new RangeError('reserveBytes');
  const disk = await pinDisk(dataRoot, options.port ?? nativeDisk);
  const health = new DataRootHealth(disk, reserveBytes, options.timing);
  health.start();
  return health;
}
