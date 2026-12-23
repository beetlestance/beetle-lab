/** One worker operation family for decision 078: a named command with bounded arguments. */
export interface AgentOperation {
  readonly kind: 'agents';
  readonly command: string;
  readonly args: Record<string, unknown>;
}
export const AGENT_MESSAGE_BYTES = 8192;
export const AGENT_REPLY_BYTES = 262_144;
/** Enrolled and pending agents an installation may hold at once. */
export const AGENT_LIMIT = 64;
/** Decision 083: agents one person may own. */
export const PERSONAL_AGENT_LIMIT = 3;
/**
 * Runs one remote agent may hold at once, whatever capacity it reports: its report is the word of
 * another host, and the installation holds 64 executions in all.
 */
export const REMOTE_AGENT_RUN_LIMIT = 16;
