/** Decision 083: a person's own agents, and the agents they may name for a run. */
import type { FastifyInstance } from 'fastify';
import { agentItem, listOwnAgents, runAgentOptions } from '../../../../application/agents/index.js';
import { isAdmin } from '../../../../domain/access/index.js';
import type { Principal } from '../../../../domain/access/index.js';
import { ApiFault } from '../api-errors.js';
import { registerApiOperation } from '../api-route.js';
import { agentChange, agentRevoked } from './audit-detail.js';
import type { AgentRouteOptions } from './options.js';

/** A signed-in person: not a service account, and not the loopback browser, which has no identity to own anything. */
export function ownerId(principal: Principal | undefined): string {
  if (!principal || principal.kind !== 'user' || principal.via === 'local') throw new ApiFault('forbidden');
  return principal.id.toLowerCase();
}
export const viewerId = (principal: Principal | undefined): string | null =>
  principal?.kind === 'user' ? principal.id.toLowerCase() : null;

/** Who may run tests somewhere may bring their own machine; a shared agent still needs an administrator. */
function mayBringAgent(principal: Principal): boolean {
  return isAdmin(principal) || principal.grants.some((grant) => grant.role === 'member');
}

export function registerOwnAgentRoutes(server: FastifyInstance, options: AgentRouteOptions): void {
  const { store, directory, bundled } = options;
  registerApiOperation(server, 'listRunAgents', async ({ params, principal }) => {
    const workspaceId = params.workspaceId.toLowerCase();
    // A token's list is its owner's: theirs are the only personal agents it can use.
    return runAgentOptions(directory, bundled(), viewerId(principal), {
      requiredLabel: await store.requirement(workspaceId),
      personalAllowed: await store.personalAllowed(workspaceId),
    });
  });
  registerApiOperation(server, 'listMyAgents', ({ principal }) =>
    listOwnAgents(directory, bundled(), ownerId(principal)),
  );
  registerApiOperation(server, 'createMyAgent', async ({ body, principal, note }) => {
    const owner = ownerId(principal);
    if (!mayBringAgent(principal!)) throw new ApiFault('forbidden');
    if (directory.enrolmentRefusal()) throw new ApiFault('conflict');
    // No labels: a label can satisfy a workspace's required one, which is an administrator's decision.
    const created = await directory.create(body.name, [], owner);
    if (!created) throw new ApiFault('conflict');
    note?.(agentChange(null, created.agent));
    return { ...created, agent: agentItem(created.agent, directory, bundled(), owner) };
  });
  registerApiOperation(server, 'revokeMyAgent', async ({ params, principal, note }) => {
    const owner = ownerId(principal);
    const id = params.agentId.toLowerCase();
    const current = await store.get(id);
    if (current?.ownerUserId !== owner) throw new ApiFault('not_found');
    const revoked = await directory.revoke(id);
    if (!revoked) throw new ApiFault('conflict');
    note?.(agentRevoked(current, revoked.closedRuns));
    return revoked;
  });
}
