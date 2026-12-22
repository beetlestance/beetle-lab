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
