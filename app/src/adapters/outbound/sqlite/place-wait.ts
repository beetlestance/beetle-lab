import { StorageError } from './protocol.js';
import type { Operation } from './protocol.js';

/**
 * Reads that need one of the store's two large-read places (`largeLane`). A page loading several often holds both,
 * and a refusal reads and writes nothing, so it is waited out, for at most 1.55 s, instead of answering 503.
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
const PLACE_WAITS_MS = [50, 100, 200, 400, 800];

export async function whenPlaceFree<T>(kind: Operation['kind'], read: () => Promise<T>): Promise<T> {
  for (const wait of WAITING_READS.has(kind) ? PLACE_WAITS_MS : []) {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== 'queue_full') throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return read();
}
