import { value } from '@beetle/contracts/api/caller';
import { REQUEST_ID, WORKSPACE, WORKSPACE_IDS, adds, alters, input, object, reads, scopeOf } from './tool.js';
import { str, uuid, whole, workspaceParams } from './tool.js';
import { ToolRefusal } from './tool.js';
import type { Args, Tool } from './tool.js';

const ENVIRONMENT = { environmentId: uuid('Environment ID, from list_environments') };
const SETTINGS =
  '{"name":"stage","services":[{"service":"catalog","address":"https://catalog.stage.example.test"}],"variables":[{"name":"tenant","value":"demo"}],"secrets":[{"name":"api_token","provider":"env","locator":"STAGE_TOKEN"}],"agentLabel":null,"limits":{"maxRequestsPerSecond":200,"maxDurationMs":600000},"confirm":false,"adminsOnly":false}';

function save(lab: Parameters<Tool['run']>[0], args: Args): Promise<unknown> {
  const body = {
    ...(args.settings as Record<string, unknown>),
    scope: scopeOf(args),
    requestId: str(args, 'requestId'),
  };
  if (args.environmentId === undefined)
    return value(lab.api.createEnvironment({ params: workspaceParams(args), body: body as never }));
  if (args.expectedVersion === undefined) throw new ToolRefusal('expectedVersion is required to change an environment');
  return value(
    lab.api.updateEnvironment({
      params: { ...workspaceParams(args), environmentId: str(args, 'environmentId') },
      body: { ...body, expectedVersion: args.expectedVersion } as never,
    }),
  );
}

export const environmentTools: readonly Tool[] = [
  {
    name: 'list_environments',
    needs: 'read',
    title: 'List environments',
    description:
      'The environments of a workspace: addresses by service, variables, secret references (never values), agent label, limits and protection. A suite revision with environments runs only in the ones it lists.',
    inputSchema: input(WORKSPACE, [...WORKSPACE_IDS]),
    annotations: reads,
    run: (lab, args) => value(lab.api.listEnvironments({ params: workspaceParams(args) })),
  },
  {
    name: 'preview_run',
    needs: 'read',
    title: 'Preview a run in an environment',
    description:
      'What start_run would run for this revision in this environment: address, requests, files, variables, secret names, peak load and limits, with every problem that would refuse it and, in refusal, why this token may not start it. Sends no traffic. Pass digest to start_run as expectedDigest.',
    inputSchema: input({ ...WORKSPACE, ...ENVIRONMENT, revisionId: uuid('Revision to run') }, [
      ...WORKSPACE_IDS,
      'environmentId',
      'revisionId',
    ]),
    annotations: reads,
    run: (lab, args) =>
      value(
        lab.api.previewRun({
          params: workspaceParams(args),
          body: {
            scope: scopeOf(args),
            revisionId: str(args, 'revisionId'),
            environmentId: str(args, 'environmentId'),
          },
        }),
      ),
  },
  {
    name: 'get_run_config',
    needs: 'read',
    title: 'Read what a run ran',
    description:
      'The configuration and input files a run actually used. For a run in an environment this differs from its revision, which holds the shared setup.',
    inputSchema: input({ ...WORKSPACE, runId: uuid('Run ID') }, [...WORKSPACE_IDS, 'runId']),
    annotations: reads,
    run: (lab, args) =>
      value(lab.api.getRunConfig({ params: { ...workspaceParams(args), runId: str(args, 'runId') } })),
  },
  {
    name: 'save_environment',
    needs: 'settings',
    title: 'Create or change an environment',
    description: `Without environmentId creates an environment; with it and expectedVersion replaces all its settings. Needs the Owner or Admin role. A protected one (confirm or adminsOnly) is changed only by a signed-in person, so a token is refused. Use only addresses the user gave. settings is complete, for example: ${SETTINGS}`,
    inputSchema: input(
      {
        ...WORKSPACE,
        ...REQUEST_ID,
        environmentId: uuid('Only to change one'),
        expectedVersion: whole('Version you read before this change'),
        settings: object('All settings of the environment'),
      },
      [...WORKSPACE_IDS, 'requestId', 'settings'],
    ),
    annotations: alters,
    replay: true,
    run: save,
  },
  {
    name: 'archive_environment',
    needs: 'settings',
    title: 'Archive an environment',
    description: 'No new run can start in it; past runs keep what they ran with. Only when the user asks.',
    inputSchema: input(
      { ...WORKSPACE, ...REQUEST_ID, ...ENVIRONMENT, expectedVersion: whole('Version you read before this change') },
      [...WORKSPACE_IDS, 'requestId', 'environmentId', 'expectedVersion'],
    ),
    annotations: { ...adds, destructiveHint: true },
    replay: true,
    run: (lab, args) =>
      value(
        lab.api.archiveEnvironment({
          params: { ...workspaceParams(args), environmentId: str(args, 'environmentId') },
          body: {
            scope: scopeOf(args),
            requestId: str(args, 'requestId'),
            expectedVersion: args.expectedVersion as number,
          },
        }),
      ),
  },
];
