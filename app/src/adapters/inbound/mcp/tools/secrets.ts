import { value } from '@beetle/contracts/api/caller';
import { ORGANIZATION, WORKSPACE, input, reads, alters } from './tool.js';
import { str, text, uuid, whole, workspaceParams } from './tool.js';
import type { Args, Tool } from './tool.js';

/**
 * Decision 088: names and deletion only. There is deliberately no tool that sets a secret: its value would pass through
 * the chat transcript.
 */
const ENVIRONMENT = { environmentId: uuid('Environment ID, from list_environments') };
const organizationParams = (args: Args) => ({
  organizationId: str(args, 'organizationId'),
  environmentId: str(args, 'environmentId'),
});

function remove(lab: Parameters<Tool['run']>[0], args: Args): Promise<unknown> {
  const named = { secretName: str(args, 'name') };
  const organizationId = str(args, 'organizationId');
  const scope = { kind: 'organization' as const, organizationId };
  const expectedVersion = args.expectedVersion as number;
  const params = { ...organizationParams(args), ...named };
  if (args.own === true) return value(lab.api.deleteLocalSecret({ params, body: { scope, expectedVersion } }));
  if (args.workspaceId === undefined)
    return value(lab.api.deleteEnvironmentSecret({ params, body: { scope, expectedVersion } }));
  const workspace = workspaceParams(args);
  return value(
    lab.api.deleteWorkspaceSecret({
      params: { ...workspace, environmentId: str(args, 'environmentId'), ...named },
      body: { scope: { kind: 'workspace', ...workspace }, expectedVersion },
    }),
  );
}

export const secretTools: readonly Tool[] = [
  {
    name: 'list_secrets',
    needs: 'read',
    title: "List an environment's secrets",
    description:
      "Names, allowed destination and version of the secrets Lab stores for an environment: the organisation's, the workspace's with workspaceId, and your own. Values are never returned, and no tool sets one: the user does that in the web interface. A suite uses one as {{secret.NAME}} in a header or a body.",
    inputSchema: input({ ...WORKSPACE, ...ENVIRONMENT }, ['organizationId', 'environmentId']),
    annotations: reads,
    run: (lab, args) =>
      args.workspaceId === undefined
        ? value(lab.api.listEnvironmentSecrets({ params: organizationParams(args) }))
        : value(
            lab.api.listWorkspaceSecrets({
              params: { ...workspaceParams(args), environmentId: str(args, 'environmentId') },
            }),
          ),
  },
  {
    name: 'delete_secret',
    needs: 'settings',
    title: 'Delete a secret',
    description:
      "Deletes the organisation's secret, the workspace's with workspaceId, or your own with own. Runs that need it can no longer start. Only when the user asks. A protected environment needs a signed-in person, so a token is refused there.",
    inputSchema: input(
      {
        ...ORGANIZATION,
        ...WORKSPACE,
        ...ENVIRONMENT,
        name: text('Secret name, from list_secrets'),
        own: { type: 'boolean', description: 'Your own secret of a local environment' },
        expectedVersion: whole('Version from list_secrets'),
      },
      ['organizationId', 'environmentId', 'name', 'expectedVersion'],
    ),
    annotations: { ...alters, destructiveHint: true },
    run: remove,
  },
];
