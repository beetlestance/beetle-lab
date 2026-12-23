import type { LabClient } from '@beetle/contracts/api/caller';
import type { TokenPermission, WorkspaceScope } from '@beetle/contracts/api';

export type Schema = Readonly<Record<string, unknown>>;
export type Args = Readonly<Record<string, unknown>>;
/** A call the tool itself turns down, with a message for the caller. */
export class ToolRefusal extends Error {}

export interface Tool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Readonly<Record<string, Schema>>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
  readonly annotations: Readonly<Record<string, boolean>>;
  /** The token permission its requests need: left out of the list for a token known to lack it. */
  readonly needs?: TokenPermission;
  /** Changes something: the caller must name a `requestId`, which the answer repeats. */
  readonly replay?: boolean;
  /** Whether this call holds the connection while something finishes; such calls are limited per token. */
  readonly waits?: (args: Args) => boolean;
  /** The arguments have been checked against `inputSchema`'s names and simple types; the API checks the rest. */
  /** `signal` ends when the client has gone: stop waiting then. */
  run(lab: LabClient, args: Args, signal: AbortSignal): Promise<unknown>;
}

export const text = (description: string): Schema => ({ type: 'string', description });
export const whole = (description: string): Schema => ({ type: 'integer', minimum: 0, description });
export const object = (description: string): Schema => ({ type: 'object', description });
export const uuid = (description: string): Schema => ({ type: 'string', format: 'uuid', description });

export const ORGANIZATION = { organizationId: uuid('Organisation ID, from list_organizations') };
export const WORKSPACE = { ...ORGANIZATION, workspaceId: uuid('Workspace ID, from list_workspaces') };
export const WORKSPACE_IDS = ['organizationId', 'workspaceId'];
export const PAGE = {
  limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Items in the page; 20 when omitted' },
  cursor: text('nextCursor of the previous page'),
};
export const REQUEST_ID = {
  requestId: uuid(
    'A UUID you choose once for this intended change. Retry with the same one and the same arguments; a new one is a new change.',
  ),
};

export const reads = { readOnlyHint: true, openWorldHint: false };
export const adds = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Removes, stops or reconfigures something. */
export const alters = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

export function input(properties: Record<string, Schema>, required: readonly string[]): Tool['inputSchema'] {
  return { type: 'object', properties, required, additionalProperties: false };
}
export const str = (args: Args, name: string): string => args[name] as string;
export const workspaceParams = (args: Args) => ({
  organizationId: str(args, 'organizationId'),
  workspaceId: str(args, 'workspaceId'),
});
export const scopeOf = (args: Args): WorkspaceScope => ({ kind: 'workspace', ...workspaceParams(args) });
export const page = (args: Args) => ({
  limit: Math.min(50, Math.max(1, typeof args.limit === 'number' ? args.limit : 20)),
  ...(args.cursor === undefined ? {} : { cursor: str(args, 'cursor') as never }),
});
/** The named arguments that were given, for a request's optional fields. */
export const given = (args: Args, ...names: string[]): Record<string, unknown> =>
  Object.fromEntries(names.filter((name) => args[name] !== undefined).map((name) => [name, args[name]]));
