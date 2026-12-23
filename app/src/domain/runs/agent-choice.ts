/**
 * Decision 083: which agents a run may use. The same rules apply when the run is created and again when it is claimed,
 * so that a change in between (an agent made personal, a person removed) is honoured.
 */
export type AgentChoice =
  | { readonly kind: 'any' }
  | { readonly kind: 'label'; readonly label: string }
  | { readonly kind: 'agent'; readonly agentId: string };

export interface ChoosableAgent {
  readonly id: string;
  /** Null for a shared agent. */
  readonly ownerUserId: string | null;
  readonly labels: readonly string[];
}
export interface AgentDemand {
  /** What the person starting the run picked; null: nothing. */
  readonly choice: AgentChoice | null;
  /** The administrator's rule for shared agents: it applies to every choice. */
  readonly workspaceLabel: string | null;
  /** Only a default: an explicit choice replaces it. */
  readonly suiteLabel: string | null;
  /** Required by the run's environment; null for a run without one. */
  readonly environmentLabel: string | null;
  /** Who started the run, if they are a person who may still run in its workspace; only they use their own agents. */
  readonly person: string | null;
  /** The workspace's "Allow personal agents" setting. */
  readonly personalAllowed: boolean;
}

/**
 * Whether a personal agent may take a run: only when its owner named it, is still allowed to run there, and the
 * workspace allows personal agents. Anything else that must keep runs off personal machines belongs here.
 */
function ownerMayUse(agent: ChoosableAgent, demand: AgentDemand): boolean {
  const named = demand.choice?.kind === 'agent' && demand.choice.agentId.toLowerCase() === agent.id;
  return demand.personalAllowed && named && demand.person === agent.ownerUserId;
}

export function allowsAgent(agent: ChoosableAgent, demand: AgentDemand): boolean {
  const { choice, workspaceLabel, suiteLabel, environmentLabel } = demand;
  // An environment's label is required of every agent, a personal one too.
  if (environmentLabel !== null && !agent.labels.includes(environmentLabel)) return false;
  // A personal agent needs no label, and its labels attract nothing.
  if (agent.ownerUserId !== null) return ownerMayUse(agent, demand);
  if (workspaceLabel !== null && !agent.labels.includes(workspaceLabel)) return false;
  if (choice === null) return suiteLabel === null || agent.labels.includes(suiteLabel);
  if (choice.kind === 'agent') return choice.agentId.toLowerCase() === agent.id;
  return choice.kind === 'any' || agent.labels.includes(choice.label);
}
