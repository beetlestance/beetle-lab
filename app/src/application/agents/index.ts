/** Decision 078: the agents as the Agents screen shows them. */
import type { AgentItem, AgentList, RunAgentOptions } from '@beetle/contracts/api';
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
export function agentItem(
  record: AgentRecord,
  directory: AgentDirectory,
  bundled: AgentStatusView | null,
  viewer: string | null,
): AgentItem {
  const live = record.kind === 'bundled' ? bundledLive(bundled) : directory.status(record.id);
  const { id, kind, name, draining, release, createdAt, lastSeenAt, revokedAt, tokenExpiresAt, activeRuns } = record;
  const { ownerUserId, ownerName } = record;
  return {
    ...{ id, kind, name, draining, release, createdAt, lastSeenAt, revokedAt, tokenExpiresAt, activeRuns },
    labels: [...record.labels],
    status: state(record, live),
    capacity: capacity(live),
    owner: ownerUserId === null ? null : { id: ownerUserId, name: ownerName ?? '', mine: ownerUserId === viewer },
  };
}
export async function listAgents(
  directory: AgentDirectory,
  bundled: AgentStatusView | null,
  viewer: string | null,
): Promise<AgentList> {
  const records = await directory.records();
  return {
    items: records.map((record) => agentItem(record, directory, bundled, viewer)),
    enrolment: directory.enrolmentRefusal() ?? 'available',
  };
}
/** Decision 083: one person's own agents, the ones still there. */
export async function listOwnAgents(
  directory: AgentDirectory,
  bundled: AgentStatusView | null,
  owner: string,
): Promise<AgentList> {
  const list = await listAgents(directory, bundled, owner);
  return { ...list, items: list.items.filter((item) => item.owner?.mine && item.status !== 'revoked') };
}
/**
 * The agents a person may name for a run in a workspace, among those that have joined: shared ones carrying the
 * workspace's required label, and their own where the workspace allows personal agents.
 */
export async function runAgentOptions(
  directory: AgentDirectory,
  bundled: AgentStatusView | null,
  viewer: string | null,
  rule: { readonly requiredLabel: string | null; readonly personalAllowed: boolean },
): Promise<RunAgentOptions> {
  const list = await listAgents(directory, bundled, viewer);
  const { requiredLabel, personalAllowed } = rule;
  const usable = list.items.filter((item) => {
    if (item.status === 'revoked' || item.status === 'pending') return false;
    if (item.owner) return item.owner.mine && personalAllowed;
    return requiredLabel === null || item.labels.includes(requiredLabel);
  });
  return {
    items: usable.map(({ id, kind, name, labels, status, draining, owner }) => {
      return { id, kind, name, labels, status, draining, personal: owner !== null };
    }),
  };
}
