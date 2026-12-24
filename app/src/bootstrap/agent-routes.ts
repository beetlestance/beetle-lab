/** Decision 078: the Agents API over the store and the running remote agents. */
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { registerAgentRoutes } from '../adapters/inbound/http/agents/index.js';
import { StorageError } from '../adapters/outbound/sqlite/index.js';
import type { Metadata } from '../adapters/outbound/sqlite/index.js';
import { getNamespace } from '../application/namespaces/index.js';
import { getSuite } from '../application/suites/index.js';
import type { AgentStatusView } from '../ports/installation-status.js';
import type { RemoteAgents } from './remote-agents/index.js';

/**
 * A suite read takes one of the store's two large-read places, and a page loading beside it often holds both. That
 * refusal reads and writes nothing, so it is waited out here instead of answering 503.
 */
const PLACE_WAITS_MS = [50, 100, 200, 400, 800];
async function whenPlaceFree<T>(read: () => Promise<T>): Promise<T> {
  for (const wait of PLACE_WAITS_MS) {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== 'queue_full') throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return read();
}

export function registerAgents(
  server: FastifyInstance,
  store: Metadata,
  directory: RemoteAgents,
  bundled: () => AgentStatusView | null,
  authorize: onRequestAsyncHookHandler,
): void {
  registerAgentRoutes(server, {
    store: store.agents,
    directory,
    bundled,
    authorize,
    exists: ({ organizationId, workspaceId, suiteId }) =>
      suiteId
        ? whenPlaceFree(() =>
            getSuite({ scope: { kind: 'workspace', organizationId, workspaceId }, id: suiteId }, store.suites),
          )
        : getNamespace({ kind: 'workspace', scope: { kind: 'organization', organizationId }, id: workspaceId }, store),
  });
}
