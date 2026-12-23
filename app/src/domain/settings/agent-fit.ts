import { SemanticError } from '../namespaces/index.js';
import { capacityKeys } from './capacity.js';
import type { CapacityKey, OrganizationCapacity, RunSizing } from './capacity.js';

/** CPU and memory one run holds, or the most one agent can hold for one run. */
export type RunSize = OrganizationCapacity;

/** The agents whose capacity is known and whose labels allow the run. */
export interface AgentSizes {
  /** Every one that is not revoked, draining ones included. */
  all: readonly RunSize[];
  /** Those that take new runs now, offline ones included. */
  taking: readonly RunSize[];
}

/** No agent that may run the suite can hold what was asked for. */
export class NoAgentFits extends SemanticError {
  constructor(readonly largest: RunSize) {
    super('invalid_value');
    this.name = 'NoAgentFits';
  }
}

export const holds = (agent: RunSize, size: RunSize) => capacityKeys.every((key) => size[key] <= agent[key]);

/** The agent that keeps the most of `size`, CPU and memory weighed alike; null without agents. */
export function closestAgent(size: RunSize, agents: readonly RunSize[]): RunSize | null {
  const kept = (agent: RunSize) =>
    capacityKeys.reduce((sum, key) => sum + Math.min(size[key], agent[key]) / size[key], 0);
  return agents.reduce<RunSize | null>((best, agent) => (!best || kept(agent) > kept(best) ? agent : best), null);
}

/**
 * Decision 036, amended: a size never exceeds the one agent it is capped to, so CPU and memory are
 * never taken from two agents. What the request names must fit some agent, or the start is refused;
 * the rest is capped. Without a known agent the size stands.
 */
export function fitAgents(
  size: RunSize,
  requested: Partial<Record<CapacityKey, number>> | undefined,
  agents: AgentSizes,
): RunSizing['budget'] {
  if (agents.all.length === 0) return size;
  const named = capacityKeys.filter((key) => requested?.[key] !== undefined);
  const enough = (agent: RunSize) => named.every((key) => size[key] <= agent[key]);
  const holding = agents.all.filter(enough);
  if (holding.length === 0) throw new NoAgentFits(closestAgent(size, agents.all)!);
  const taking = agents.taking.filter(enough);
  const agent = closestAgent(size, taking.length > 0 ? taking : holding)!;
  return {
    cpuMillis: Math.min(size.cpuMillis, agent.cpuMillis),
    memoryBytes: Math.min(size.memoryBytes, agent.memoryBytes),
  };
}
