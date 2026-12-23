import { addResources } from '../admission/index.js';
import { JournalError } from '../journal/index.js';
import type { Journal } from '../journal/index.js';
import { ReceivedInputs } from '../received-inputs/index.js';
import type { AgentRuntimeOptions } from './types.js';

const BEFORE_COPY: readonly string[] = ['offered', 'admitted', 'preparing'];
/** Decision 078: a remote agent's input folder, filled by its backend. The bundled agent has none of its own. */
export function receivedInputs(
  options: AgentRuntimeOptions,
  journal: Pick<Journal, 'get'>,
): { receivedInputs?: ReceivedInputs } {
  const root = options.receivedInputRoot;
  if (root === undefined) return {};
  const { controlReserve, headroom } = options.configuration;
  const overhead = addResources(controlReserve, headroom);
  const inputs = new ReceivedInputs({
    root,
    minimumFreeBytes: Math.max(options.minimumFreeBytes, overhead.outputBytes + overhead.stagingBytes),
    stage: async ({ organizationId, workspaceId, attemptId }) => {
      try {
        const { state } = await journal.get({ organizationId, workspaceId, attemptId });
        return BEFORE_COPY.includes(state) ? 'before' : 'past';
      } catch (error) {
        if (error instanceof JournalError && error.code === 'not_found') return 'unknown';
        // A settled run has left the journal's serving table: it ended long ago.
        if (error instanceof JournalError && error.code === 'conflict') return 'past';
        throw error;
      }
    },
  });
  return { receivedInputs: inputs };
}
