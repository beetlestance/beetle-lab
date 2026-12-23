import { InputByteError } from '../../ports/input-bytes.js';
import type { InputService } from '../../ports/input-service.js';
import type { RunnerInputSource } from '../../ports/runner.js';
import { storeFailed } from '../../ports/store-failure.js';

/** Agents sent to at once, and files held in memory for them (8 MiB each at most). */
const TRANSFERS = 4;
/** A file no turn has asked for this long is dropped; longer than any pause between two turns. */
const KEEP_MS = 30_000;
const HOLD_MS = [1000, 2000, 4000, 8000] as const;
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
/** The files being sent, least recently used first. */
class Held {
  private readonly files = new Map<string, { bytes: Uint8Array; timer: NodeJS.Timeout }>();
  get(key: string): Uint8Array | undefined {
    const bytes = this.files.get(key)?.bytes;
    if (bytes) this.set(key, bytes);
    return bytes;
  }
  set(key: string, bytes: Uint8Array): void {
    this.drop(key);
    this.files.set(key, { bytes, timer: setTimeout(() => this.drop(key), KEEP_MS).unref() });
    if (this.files.size > TRANSFERS) this.drop(this.files.keys().next().value!);
  }
  private drop(key: string): void {
    clearTimeout(this.files.get(key)?.timer);
    this.files.delete(key);
  }
}
/** Pauses after cut pieces, by attempt. An entry nobody asked about since is dropped with the next one added. */
function holds(now: () => number): Pick<RunnerInputSource, 'waiting' | 'hold' | 'resume'> {
  const held = new Map<string, { until: number; times: number }>();
  return {
    waiting: (attemptId) => (held.get(attemptId)?.until ?? 0) > now(),
    hold(attemptId) {
      for (const [key, { until }] of held) if (until + KEEP_MS < now()) held.delete(key);
      const times = held.get(attemptId)?.times ?? 0;
      held.set(attemptId, { until: now() + HOLD_MS[Math.min(times, HOLD_MS.length - 1)]!, times: times + 1 });
    },
    resume: (attemptId) => void held.delete(attemptId),
  };
}
async function readWhole(
  service: InputService,
  { organizationId, workspaceId }: Parameters<RunnerInputSource['read']>[0],
  input: Parameters<RunnerInputSource['read']>[1],
  signal?: AbortSignal,
): Promise<Uint8Array | undefined> {
  const chunks: Uint8Array[] = [];
  const scope = { kind: 'workspace', organizationId, workspaceId } as const;
  const write = (chunk: Uint8Array) => Promise.resolve(void chunks.push(Uint8Array.from(chunk)));
  const record = await service.read({ scope, id: input.id }, undefined, { write }, signal ? { signal } : {});
  return record.sha256 === input.sha256 && record.bytes === input.bytes ? Buffer.concat(chunks) : undefined;
}
/** What remote agents are sent: the installation's published inputs, from local disk or the S3 store alike. */
export function runnerInputs(service: InputService | undefined): RunnerInputSource {
  let active = 0;
  const files = new Held();
  return Object.freeze<RunnerInputSource>({
    ...holds(() => performance.now()),
    enter: () => {
      if (active >= TRANSFERS) return null;
      active += 1;
      return () => void (active -= 1);
    },
    read: async (scope, input, signal) => {
      if (!service) return 'unreadable';
      const key = [scope.organizationId, scope.workspaceId, input.id, input.sha256].join('/').toLowerCase();
      const known = files.get(key);
      if (known) return known;
      try {
        const bytes = await readWhole(service, scope, input, signal);
        if (!bytes) return 'unreadable';
        files.set(key, bytes);
        return bytes;
      } catch (error) {
        return readFailure(error);
      }
    },
  });
}
