import { InputByteError } from '../../ports/input-bytes.js';
import type { InputService } from '../../ports/input-service.js';
import type { RunnerInputSource } from '../../ports/runner.js';
import { storeFailed } from '../../ports/store-failure.js';

/** Files under way at once over all agents; each is held in memory while it is sent (8 MiB at most). */
const TRANSFERS = 4;
/** Asking again will not help: the input is gone, damaged or not the one the run named. */
const LASTING = new Set(['invalid_input', 'integrity', 'custody_missing', 'conflict', 'not_found']);
const PASSING = new Set(['busy', 'closed', 'cancelled', 'queue_full']);

function readFailure(error: unknown): 'busy' | 'unreadable' {
  const code = error instanceof Error ? (error as Error & { code?: unknown }).code : undefined;
  if (typeof code !== 'string') throw error;
  if (PASSING.has(code)) return 'busy';
  if (LASTING.has(code)) return 'unreadable';
  // Only the metadata store failing may stop the delivery loop, not a file or object store.
  if (storeFailed(error) && !(error instanceof InputByteError)) throw error;
  throw Object.assign(new Error('Run input could not be read', { cause: error }), { code: 'input_store_unavailable' });
}
/** What remote agents are sent: the installation's published inputs, from local disk or the S3 store alike. */
export function runnerInputs(service: InputService | undefined): RunnerInputSource {
  let active = 0;
  return Object.freeze<RunnerInputSource>({
    enter: () => {
      if (active >= TRANSFERS) return null;
      active += 1;
      return () => void (active -= 1);
    },
    read: async ({ organizationId, workspaceId }, input, offset, signal) => {
      if (!service) return 'unreadable';
      const chunks: Uint8Array[] = [];
      const scope = { kind: 'workspace', organizationId, workspaceId } as const;
      const write = (chunk: Uint8Array) => Promise.resolve(void chunks.push(Uint8Array.from(chunk)));
      try {
        const range = { start: offset, endExclusive: input.bytes };
        const record = await service.read({ scope, id: input.id }, range, { write }, signal ? { signal } : {});
        if (record.sha256 !== input.sha256 || record.bytes !== input.bytes) return 'unreadable';
        return Buffer.concat(chunks);
      } catch (error) {
        return readFailure(error);
      }
    },
  });
}
