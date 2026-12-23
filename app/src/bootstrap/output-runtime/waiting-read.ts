import { setTimeout as sleep } from 'node:timers/promises';
import { OutputByteError } from '../../ports/output-bytes.js';
import type { OutputByteStore, OutputFileJob } from '../../ports/output-bytes.js';
import type { OutputBinding } from '../../domain/output-owner/index.js';

type Read = OutputByteStore<OutputBinding>['read'];
const RETRY_MS = 25;

/**
 * The store runs two jobs at once and refuses a third as `busy`. One run page reads its report,
 * its metric history and its profiles together, so a read waits for its turn until its own
 * deadline. A read that has written anything is never started again.
 */
export function waitingRead(read: Read): Read {
  return (request, context) => {
    let written = false;
    const sink = {
      write: (bytes: Uint8Array) => {
        written = true;
        return request.sink.write(bytes);
      },
    };
    const admitted = async (): Promise<OutputFileJob<void>> => {
      for (;;) {
        const job = read({ ...request, sink }, context);
        const busy = await job.result.then(
          () => false,
          (error: unknown) => error instanceof OutputByteError && error.code === 'busy',
        );
        if (!busy || written || context.signal?.aborted || performance.now() + RETRY_MS >= context.deadline) return job;
        await job.settled;
        await sleep(RETRY_MS);
      }
    };
    const job = admitted();
    return { result: job.then((last) => last.result), settled: job.then((last) => last.settled) };
  };
}
