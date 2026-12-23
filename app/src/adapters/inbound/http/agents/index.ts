/** Decision 078: managing agents (Owner or Admin) and the label a workspace or suite requires. */
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { agentItem, listAgents } from '../../../../application/agents/index.js';
import type { AgentDirectory, AgentRecord, AgentStore } from '../../../../ports/agents.js';
import type { AgentStatusView } from '../../../../ports/installation-status.js';
import { ApiFault } from '../api-errors.js';
import { registerApiOperation } from '../api-route.js';
import { changedValues } from '../settings/audit-detail.js';

export interface AgentRouteOptions {
  readonly store: AgentStore;
  readonly directory: AgentDirectory;
  /** The bundled agent's last capacity sample. */
  readonly bundled: () => AgentStatusView | null;
  /** Throws `not_found` when the workspace, or the suite in it, does not exist. */
  readonly exists: (scope: { organizationId: string; workspaceId: string; suiteId?: string }) => Promise<unknown>;
  readonly authorize: onRequestAsyncHookHandler;
}
async function found(store: AgentStore, id: string): Promise<AgentRecord> {
  const record = await store.get(id);
  if (!record) throw new ApiFault('not_found');
  return record;
}

function registerManagement(server: FastifyInstance, options: AgentRouteOptions): void {
  const { store, directory, bundled } = options;
  registerApiOperation(server, 'listAgents', () => listAgents(directory, bundled()));
  registerApiOperation(server, 'createAgent', async ({ body }) => {
    if (directory.enrolmentRefusal()) throw new ApiFault('conflict');
    const created = await directory.create(body.name, body.labels);
    // The only other refusal is a name already in use.
    if (!created) throw new ApiFault('conflict');
    return { ...created, agent: agentItem(created.agent, directory, bundled()) };
  });
  registerApiOperation(server, 'patchAgent', async ({ params, body }) => {
    const id = params.agentId.toLowerCase();
    await found(store, id);
    const changed = await store.update(id, {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.labels === undefined ? {} : { labels: body.labels }),
      ...(body.draining === undefined ? {} : { draining: body.draining }),
    });
    // Revoked, a taken name, or renaming the bundled agent.
    if (!changed) throw new ApiFault('conflict');
    return agentItem(changed, directory, bundled());
  });
  registerApiOperation(server, 'revokeAgent', async ({ params }) => {
    const id = params.agentId.toLowerCase();
    await found(store, id);
    const revoked = await directory.revoke(id);
    if (!revoked) throw new ApiFault('conflict');
    return revoked;
  });
}
function registerRequirements(server: FastifyInstance, { store, exists }: AgentRouteOptions): void {
  const read = async (scopeId: string) => ({ label: await store.requirement(scopeId) });
  registerApiOperation(server, 'getWorkspaceAgentLabel', async ({ params }) => {
    await exists(params);
    return read(params.workspaceId.toLowerCase());
  });
  const noteLabel = async (scopeId: string, label: string | null, note: ((detail: string) => void) | undefined) =>
    note?.(changedValues({ agentLabel: await store.requirement(scopeId) }, { agentLabel: label }));
  registerApiOperation(server, 'putWorkspaceAgentLabel', async ({ params, body, note }) => {
    await exists(params);
    const workspaceId = params.workspaceId.toLowerCase();
    const organizationId = params.organizationId.toLowerCase();
    await noteLabel(workspaceId, body.label, note);
    await store.putRequirement({
      scopeKind: 'workspace',
      scopeId: workspaceId,
      organizationId,
      workspaceId,
      label: body.label,
    });
    return read(workspaceId);
  });
  registerApiOperation(server, 'getSuiteAgentLabel', async ({ params }) => {
    await exists(params);
    return read(params.suiteId.toLowerCase());
  });
  registerApiOperation(server, 'putSuiteAgentLabel', async ({ params, body, note }) => {
    await exists(params);
    const scopeId = params.suiteId.toLowerCase();
    await noteLabel(scopeId, body.label, note);
    await store.putRequirement({
      scopeKind: 'suite',
      scopeId,
      organizationId: params.organizationId.toLowerCase(),
      workspaceId: params.workspaceId.toLowerCase(),
      label: body.label,
    });
    return read(scopeId);
  });
  registerApiOperation(server, 'getRunAgent', async ({ params }) => ({
    agent: await store.runAgent({
      runId: params.runId.toLowerCase(),
      organizationId: params.organizationId.toLowerCase(),
      workspaceId: params.workspaceId.toLowerCase(),
    }),
  }));
}
export function registerAgentRoutes(server: FastifyInstance, options: AgentRouteOptions): void {
  server.register(async (scoped) => {
    scoped.addHook('onRequest', options.authorize);
    registerManagement(scoped, options);
    registerRequirements(scoped, options);
  });
}
