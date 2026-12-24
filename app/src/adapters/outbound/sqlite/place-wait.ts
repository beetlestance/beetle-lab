import { AsyncResource } from 'node:async_hooks';
import { StorageError } from './protocol.js';
import type { Operation } from './protocol.js';
import type { largeLane } from './input.js';

/**
 * Reads that need one of the store's two large-read places (`largeLane`). Many pages or people loading at once hold
 * both, and a refusal reads and writes nothing, so they wait in turn instead of answering 503.
 * `readLiveHistory` is not here: the live page asks again itself.
 */
const WAITING_READS = new Set<Operation['kind']>([
  'getSuite',
  'getRevision',
  'listSuites',
  'listRevisions',
  'getExportOriginal',
  'listExports',
  'getRunResult',
  'getRunConfig',
  'getRunStoppedHistory',
  'getRunEvents',
  'listRunArtifacts',
]);
/**
 * Places that requests leave free. Several of the backend's own loops stop for good on a refusal, and with the
 * output loop the backend itself stops, so a burst of requests must never take every place.
 */
const KEPT_FREE = 8;
/** Each waiter holds only its checked request, at most 64 KiB. The API server takes 64 connections. */
const MAX_WAITERS = 64;
/** Inside the 5 s the shortest of these requests' callers allow. */
const MAX_WAIT_MS = 3000;

export type Lane = ReturnType<typeof largeLane>;
interface Waiter {
  lane: Lane;
  start(): void;
}
/** In the order they are served. */
type Line = 'backend' | 'backend_large' | 'request' | 'request_large';
const LINES: readonly Line[] = ['backend', 'backend_large', 'request', 'request_large'];

export interface Places {
  /** Operations sent and not answered. */
  inFlight(): number;
  readonly limit: number;
  largeRefused(lane: Lane): boolean;
  /** The store is closing or has failed: nothing waits any more, and sending says so. */
  ended(): boolean;
}

/** First come, first served in each line. A place goes to the next waiter as soon as it is free, with no polling. */
export class PlaceQueue {
  private readonly lines: Record<Line, Waiter[]> = { backend: [], backend_large: [], request: [], request_large: [] };

  constructor(private readonly places: Places) {}

  /**
   * Whether this operation waits when there is no place. Not `runtime`, whose observation would expire, nor
   * the producers' large work: their callers skip a turn. Of a request's large work only the reads wait.
   */
  waits(kind: Operation['kind'], lane: Lane, request: boolean): boolean {
    if (kind === 'runtime' || lane === 'background') return false;
    return !request || !lane || WAITING_READS.has(kind);
  }

  run<T>(lane: Lane, request: boolean, send: () => Promise<T>): Promise<T> {
    const line: Line = request ? (lane ? 'request_large' : 'request') : lane ? 'backend_large' : 'backend';
    const waiting = this.lines[line];
    if (this.places.ended() || (!waiting.length && this.free(line, lane))) return send();
    if (request && waiting.length >= MAX_WAITERS) return Promise.reject(new StorageError('queue_full'));
    return new Promise<T>((resolve, reject) => {
      // The backend's own work has no limit here: the store's stall watchdog ends it if nothing is answered.
      const timer = request
        ? setTimeout(() => {
            waiting.splice(waiting.indexOf(waiter), 1);
            reject(new StorageError('queue_full'));
            this.next();
          }, MAX_WAIT_MS)
        : undefined;
      const waiter: Waiter = {
        lane,
        // Another call's reply starts this one, so keep the caller this read acts for (`access/acting.ts`).
        start: AsyncResource.bind(() => {
          clearTimeout(timer);
          send().then(resolve, reject);
        }),
      };
      waiting.push(waiter);
    });
  }

  /** Call whenever a place may have come free. */
  next(): void {
    for (const line of LINES) {
      const waiting = this.lines[line];
      while (waiting.length && (this.places.ended() || this.free(line, waiting[0]!.lane))) waiting.shift()!.start();
    }
  }

  private free(line: Line, lane: Lane): boolean {
    const kept = line === 'request' || line === 'request_large' ? Math.min(KEPT_FREE, this.places.limit - 1) : 0;
    return this.places.inFlight() < this.places.limit - kept && !this.places.largeRefused(lane);
  }
}
