/** One worker operation family for decision 077: a named command with closed, checked arguments. */
export interface AccessOperation {
  readonly kind: 'access';
  readonly command: string;
  readonly args: Record<string, unknown>;
}
export const ACCESS_MESSAGE_BYTES = 16384;
export const ACCESS_REPLY_BYTES = 1_048_576;
/** The workspaces one change of a member may name; a change is of what differs, so a longer list is sent in parts. */
export const MEMBER_WORKSPACES = 100;
