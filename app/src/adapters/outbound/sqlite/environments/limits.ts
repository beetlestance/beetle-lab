/** One worker operation family: a named command with bounded arguments, as the agents family does. */
export interface EnvironmentOperation {
  readonly kind: 'environments';
  readonly command: string;
  readonly args: Record<string, unknown>;
}
/** One stored document: settings, or the values one workspace or person adds. A full list of them fits one reply. */
export const ENVIRONMENT_DOCUMENT_BYTES = 61_440;
export const ENVIRONMENT_MESSAGE_BYTES = 1_048_576;
/** A full list: the limit of environments, each at its largest, with a workspace's values beside them. */
export const ENVIRONMENT_REPLY_BYTES = 2_097_152;
/** Unarchived environments in one organization. */
export const ENVIRONMENT_LIMIT = 16;
