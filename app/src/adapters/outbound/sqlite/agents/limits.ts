/** One worker operation family for decision 078: a named command with bounded arguments. */
export interface AgentOperation {
  readonly kind: 'agents';
  readonly command: string;
  readonly args: Record<string, unknown>;
}
export const AGENT_MESSAGE_BYTES = 8192;
export const AGENT_REPLY_BYTES = 262_144;
/** Shared agents, enrolled and pending, an installation may hold at once, the bundled one included. */
export const AGENT_LIMIT = 64;
/** Decision 083: personal agents have places of their own, so that they never take a shared agent's. */
export const PERSONAL_AGENT_LIMIT = 3;
export const PERSONAL_AGENT_TOTAL = 32;
/**
 * Runs one remote agent may hold at once, whatever capacity it reports: its report is the word of
 * another host, and the installation holds 64 executions in all.
 */
export const REMOTE_AGENT_RUN_LIMIT = 16;
