import type { onRequestAsyncHookHandler } from 'fastify';
import type { AgentDirectory, AgentStore } from '../../../../ports/agents.js';
import type { AgentStatusView } from '../../../../ports/installation-status.js';

export interface AgentRouteOptions {
  readonly store: AgentStore;
  readonly directory: AgentDirectory;
  /** The bundled agent's last capacity sample. */
  readonly bundled: () => AgentStatusView | null;
  /** Throws `not_found` when the workspace, or the suite in it, does not exist. */
  readonly exists: (scope: { organizationId: string; workspaceId: string; suiteId?: string }) => Promise<unknown>;
  readonly authorize: onRequestAsyncHookHandler;
}
