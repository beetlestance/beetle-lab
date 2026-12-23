/** Decision 078: the agents as the Agents screen shows them. */
import type { AgentItem, AgentList } from '@beetle/contracts/api';
import type { AgentDirectory, AgentRecord } from '../../ports/agents.js';
import type { AgentStatusView } from '../../ports/installation-status.js';

type Live = { online: boolean; view: AgentStatusView } | null;
/** The bundled agent has no tunnel: it is online whenever its last sample was answered. */
function bundledLive(view: AgentStatusView | null): Live {
  return view ? { online: view.last !== null && view.last.kind !== 'unreachable', view } : null;
}
function state(record: AgentRecord, live: Live): AgentItem['status'] {
  if (record.revokedAt !== null) return 'revoked';
  if (record.kind === 'remote' && record.journalAuthority === null) return 'pending';
  if (!live?.online) return 'offline';
  return live.view.last?.kind === 'ready' ? 'ready' : 'not_ready';
}
function capacity(live: Live): AgentItem['capacity'] {
  const facts = live?.view.lastFacts;
  const limit = facts?.poolLimit ?? facts?.daemon;
  return limit ? { cpuMillis: limit.cpuMillis, memoryBytes: limit.memoryBytes } : null;
}
export function agentItem(record: AgentRecord, directory: AgentDirectory, bundled: AgentStatusView | null): AgentItem {
  const live = record.kind === 'bundled' ? bundledLive(bundled) : directory.status(record.id);
  const { id, kind, name, draining, release, createdAt, lastSeenAt, revokedAt, tokenExpiresAt, activeRuns } = record;
  return {
    ...{ id, kind, name, draining, release, createdAt, lastSeenAt, revokedAt, tokenExpiresAt, activeRuns },
    labels: [...record.labels],
    status: state(record, live),
    capacity: capacity(live),
  };
}
export async function listAgents(directory: AgentDirectory, bundled: AgentStatusView | null): Promise<AgentList> {
  const records = await directory.records();
  return {
    items: records.map((record) => agentItem(record, directory, bundled)),
    enrolment: directory.enrolmentRefusal() ?? 'available',
  };
}
