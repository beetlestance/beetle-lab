/** One worker operation family: a named command with bounded arguments, as the agents family does. */
export interface EnvironmentOperation {
  readonly kind: 'environments';
  readonly command: string;
  readonly args: Record<string, unknown>;
}
/** One environment's stored settings. */
export const ENVIRONMENT_DOCUMENT_BYTES = 65_536;
export const ENVIRONMENT_MESSAGE_BYTES = 131_072;
/** A full list: the limit of environments, each at its largest. */
export const ENVIRONMENT_REPLY_BYTES = 1_572_864;
/** Unarchived environments in one workspace. */
export const ENVIRONMENT_LIMIT = 16;
