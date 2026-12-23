/** Decision 078: managing agents (Owner or Admin) and the label a workspace or suite requires. */
import type { FastifyInstance } from 'fastify';
import { agentItem, listAgents } from '../../../../application/agents/index.js';
import type { AgentRecord, AgentStore } from '../../../../ports/agents.js';
import { ApiFault } from '../api-errors.js';
import { registerApiOperation } from '../api-route.js';
import { changedValues } from '../settings/audit-detail.js';
import type { Principal } from '../../../../domain/access/index.js';
import { agentChange, agentRevoked } from './audit-detail.js';
import type { AgentRouteOptions } from './options.js';
import { ownerId, registerOwnAgentRoutes, viewerId } from './own.js';

export type { AgentRouteOptions } from './options.js';

async function found(store: AgentStore, id: string): Promise<AgentRecord> {
  const record = await store.get(id);
  if (!record) throw new ApiFault('not_found');
  return record;
}

/**
 * The owner a change asks for. An administrator may take a shared agent as their own, never another person's; only the
 * owner shares it again, so nobody's machine is opened to others without them.
 */
function newOwner(record: AgentRecord, personal: boolean | undefined, principal: Principal | undefined) {
  if (personal === undefined) return {};
  const caller = ownerId(principal);
  if (record.ownerUserId !== null && record.ownerUserId !== caller) throw new ApiFault('forbidden');
  return { ownerUserId: personal ? caller : null };
}

function registerManagement(server: FastifyInstance, options: AgentRouteOptions): void {
  const { store, directory, bundled } = options;
  registerApiOperation(server, 'listAgents', ({ principal }) => listAgents(directory, bundled(), viewerId(principal)));
  registerApiOperation(server, 'createAgent', async ({ body, principal, note }) => {
    if (directory.enrolmentRefusal()) throw new ApiFault('conflict');
    const owner = body.personal ? ownerId(principal) : null;
    const created = await directory.create(body.name, body.labels, owner);
    // The only other refusal is a name already in use.
    if (!created) throw new ApiFault('conflict');
    note?.(agentChange(null, created.agent));
    return { ...created, agent: agentItem(created.agent, directory, bundled(), viewerId(principal)) };
  });
  registerApiOperation(server, 'patchAgent', async ({ params, body, principal, note }) => {
    const id = params.agentId.toLowerCase();
    const current = await found(store, id);
    const changed = await store.update(id, {
      ...newOwner(current, body.personal, principal),
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.labels === undefined ? {} : { labels: body.labels }),
      ...(body.draining === undefined ? {} : { draining: body.draining }),
    });
    // Revoked, a taken name, or renaming the bundled agent.
    if (!changed) throw new ApiFault('conflict');
    note?.(agentChange(current, changed));
    return agentItem(changed, directory, bundled(), viewerId(principal));
  });
  registerApiOperation(server, 'revokeAgent', async ({ params, note }) => {
    const id = params.agentId.toLowerCase();
    const current = await found(store, id);
    const revoked = await directory.revoke(id);
    if (!revoked) throw new ApiFault('conflict');
    note?.(agentRevoked(current, revoked.closedRuns));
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
  registerApiOperation(server, 'getWorkspacePersonalAgents', async ({ params }) => {
    await exists(params);
    return { allowed: await store.personalAllowed(params.workspaceId.toLowerCase()) };
  });
  registerApiOperation(server, 'putWorkspacePersonalAgents', async ({ params, body, note }) => {
    await exists(params);
    const workspaceId = params.workspaceId.toLowerCase();
    const before = await store.personalAllowed(workspaceId);
    note?.(changedValues({ personalAgents: before }, { personalAgents: body.allowed }));
    await store.putPersonalAllowed(workspaceId, body.allowed);
    return { allowed: body.allowed };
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
    registerOwnAgentRoutes(scoped, options);
    registerRequirements(scoped, options);
  });
}
