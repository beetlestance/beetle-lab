/** Decision 083: the audit row of an agent change says which agent and what changed. Never a join token. */
import type { AgentRecord } from '../../../../ports/agents.js';
import { changedValues } from '../settings/audit-detail.js';

const facts = (agent: AgentRecord | null) =>
  agent && {
    name: agent.name,
    labels: agent.labels.join(', '),
    draining: agent.draining,
    personalOwner: agent.ownerUserId,
  };

export const agentChange = (before: AgentRecord | null, after: AgentRecord | null): string =>
  `Agent "${(after ?? before)!.name}": ${changedValues(facts(before), facts(after))}`.slice(0, 512);

export const agentRevoked = (agent: AgentRecord, closedRuns: number): string =>
  `${agent.ownerUserId === null ? 'Shared' : 'Personal'} agent "${agent.name}" revoked` +
  `${agent.ownerUserId === null ? '' : `, owner ${agent.ownerUserId}`}; ${closedRuns} unfinished runs ended`;
