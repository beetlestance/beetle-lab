/** Decision 078: the Agents API over the store and the running remote agents. */
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { registerAgentRoutes } from '../adapters/inbound/http/agents/index.js';
import type { Metadata } from '../adapters/outbound/sqlite/index.js';
import { getNamespace } from '../application/namespaces/index.js';
import { getSuite } from '../application/suites/index.js';
import type { AgentStatusView } from '../ports/installation-status.js';
import type { RemoteAgents } from './remote-agents/index.js';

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
        ? getSuite({ scope: { kind: 'workspace', organizationId, workspaceId }, id: suiteId }, store.suites)
        : getNamespace({ kind: 'workspace', scope: { kind: 'organization', organizationId }, id: workspaceId }, store),
  });
}
