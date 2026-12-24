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
/** Each waiter holds only its checked request, at most 64 KiB: 3 MiB in all at the worst. */
const MAX_WAITERS = 48;
/** Inside the 5 s the shortest of these reads' callers allow. */
const MAX_WAIT_MS = 3000;

type Lane = ReturnType<typeof largeLane>;
interface Waiter {
  lane: Lane;
  start(): void;
}

/** First come, first served. A place is handed to the next waiter as soon as it is free, with no polling. */
export class PlaceQueue {
  private readonly waiting: Waiter[] = [];

  /** `free` also answers true once the store is closing or has failed, so that `send` says so. */
  constructor(private readonly free: (lane: Lane) => boolean) {}

  waits(kind: Operation['kind']): boolean {
    return WAITING_READS.has(kind);
  }

  run<T>(lane: Lane, send: () => Promise<T>): Promise<T> {
    // A large read never passes one that is already waiting.
    if (this.free(lane) && (!lane || !this.waiting.length)) return send();
    if (this.waiting.length >= MAX_WAITERS) return Promise.reject(new StorageError('queue_full'));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(waiter), 1);
        reject(new StorageError('queue_full'));
        this.next();
      }, MAX_WAIT_MS);
      const waiter: Waiter = {
        lane,
        // Another call's reply starts this one, so keep the caller this read acts for (`access/acting.ts`).
        start: AsyncResource.bind(() => {
          clearTimeout(timer);
          send().then(resolve, reject);
        }),
      };
      this.waiting.push(waiter);
    });
  }

  /** Call whenever a place may have come free. */
  next(): void {
    while (this.waiting.length && this.free(this.waiting[0]!.lane)) this.waiting.shift()!.start();
  }
}
