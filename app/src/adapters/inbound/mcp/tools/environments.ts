import { value } from '@beetle/contracts/api/caller';
import { ORGANIZATION, REQUEST_ID, WORKSPACE, WORKSPACE_IDS, adds, alters, input, object, reads } from './tool.js';
import { scopeOf, str, text, uuid, whole, workspaceParams } from './tool.js';
import { ToolRefusal } from './tool.js';
import type { Args, Tool } from './tool.js';

const ENVIRONMENT = { environmentId: uuid('Environment ID, from list_environments') };
const VERSION = { expectedVersion: whole('Version you read before this change; 0 when nothing is set yet') };
const VALUES = text(
  'NAME=value lines, one per line; names are capitals, digits and _. Replaces every value at this level. Values are not secret.',
);
const SECRETS = {
  type: 'array',
  description: '[{"name":"api_token","provider":"env","locator":"STAGE_TOKEN"}]: references only, never secret values',
};
const SETTINGS =
  '{"name":"stage","type":"stage","agent":null,"limits":{"maxRequestsPerSecond":200,"maxDurationMs":600000},"adminsOnly":false,"confirm":false,"personalAgents":false,"values":"CATALOG_URL=https://catalog.stage.example.test\\nRPS=50","secrets":[]}';

const organizationParams = (args: Args) => ({ organizationId: str(args, 'organizationId') });
const organizationScope = (args: Args) => ({ kind: 'organization' as const, ...organizationParams(args) });
const environmentParams = (args: Args) => ({ ...organizationParams(args), environmentId: str(args, 'environmentId') });

function save(lab: Parameters<Tool['run']>[0], args: Args): Promise<unknown> {
  const body = {
    ...(args.settings as Record<string, unknown>),
    scope: organizationScope(args),
    requestId: str(args, 'requestId'),
  };
  if (args.environmentId === undefined)
    return value(lab.api.createEnvironment({ params: organizationParams(args), body: body as never }));
  if (args.expectedVersion === undefined) throw new ToolRefusal('expectedVersion is required to change an environment');
  return value(
    lab.api.updateEnvironment({
      params: environmentParams(args),
      body: { ...body, expectedVersion: args.expectedVersion } as never,
    }),
  );
}

const readTools: readonly Tool[] = [
  {
    name: 'list_environments',
    needs: 'read',
    title: 'List environments',
    description:
      "The organisation's environments: type (local, stage, prod), values, secret references (never secret values; stored secrets are listed by list_secrets), default agent, limits and protection. With workspaceId, each also has what that workspace sets; a workspace value overrides the organisation's. A suite with environments runs only in the ones it supports.",
    inputSchema: input(WORKSPACE, ['organizationId']),
    annotations: reads,
    run: (lab, args) =>
      args.workspaceId === undefined
        ? value(lab.api.listEnvironments({ params: organizationParams(args) }))
        : value(lab.api.listWorkspaceEnvironments({ params: workspaceParams(args) })),
  },
  {
    name: 'get_local_values',
    needs: 'read',
    title: 'Read your local values',
    description: 'Your own values and default agent for a local environment. No one else can read or set them.',
    inputSchema: input({ ...ORGANIZATION, ...ENVIRONMENT }, ['organizationId', 'environmentId']),
    annotations: reads,
    run: (lab, args) => value(lab.api.getLocalValues({ params: environmentParams(args) })),
  },
  {
    name: 'preview_run',
    needs: 'read',
    title: 'Preview a run in an environment',
    description:
      'What start_run would run for this revision in this environment: address, requests, files, every value with the level it came from, secret references, agent, peak load, with every problem that would refuse it, in sizeProblems why a start with this budget and these recordings would be refused for its size in snapshotRefusal why no heap snapshot may be taken there (prod: a prod environment; prod_host: a host that one names; null: allowed) and, in refusal, why this token may not start it. Sends no traffic. Pass digest to start_run as expectedDigest.',
    inputSchema: input(
      {
        ...WORKSPACE,
        ...ENVIRONMENT,
        revisionId: uuid('Revision to run'),
        runOn: object('The agent choice you will pass to start_run, if any'),
        budget: object('The limits you will pass to start_run, if any'),
        recordings: object('The recordings you will pass to start_run, if any'),
      },
      [...WORKSPACE_IDS, 'environmentId', 'revisionId'],
    ),
    annotations: reads,
    run: (lab, args) =>
      value(
        lab.api.previewRun({
          params: workspaceParams(args),
          body: {
            scope: scopeOf(args),
            revisionId: str(args, 'revisionId'),
            environmentId: str(args, 'environmentId'),
            ...(args.runOn === undefined ? {} : { runOn: args.runOn as never }),
            ...(args.budget === undefined ? {} : { budget: args.budget as never }),
            ...(args.recordings === undefined ? {} : { recordings: args.recordings as never }),
          },
        }),
      ),
  },
  {
    name: 'combine_suites',
    needs: 'read',
    title: 'Propose one suite from copies',
    description:
      'For suites copied once per environment: proposes one suite with environments that runs in each exactly what its copy runs. Changes nothing. The reply has proposal (config and environments), differences, problems (then proposal is null) and warnings. To save it, pass proposal.config and proposal.environments to create_revision of the first suite with expectedVersion = sources[0].suiteVersion, or to a new suite made with create_suite. The other suites and their runs stay as they are; no tool deletes a suite.',
    inputSchema: input(
      {
        ...WORKSPACE,
        sources: {
          type: 'array',
          description:
            '2 to 8 copies, the first being the base: [{"suiteId":"…","environmentId":"…"}], with revisionId to take another than the current one',
        },
      },
      [...WORKSPACE_IDS, 'sources'],
    ),
    annotations: reads,
    run: (lab, args) =>
      value(
        lab.api.combineSuites({
          params: workspaceParams(args),
          body: { scope: scopeOf(args), sources: args.sources as never },
        }),
      ),
  },
  {
    name: 'get_run_config',
    needs: 'read',
    title: 'Read what a run ran',
    description:
      'The configuration, input files and values a run actually used. For a run in an environment this differs from its revision, which holds the unresolved suite.',
    inputSchema: input({ ...WORKSPACE, runId: uuid('Run ID') }, [...WORKSPACE_IDS, 'runId']),
    annotations: reads,
    run: (lab, args) =>
      value(lab.api.getRunConfig({ params: { ...workspaceParams(args), runId: str(args, 'runId') } })),
  },
];

const changeTools: readonly Tool[] = [
  {
    name: 'save_environment',
    needs: 'settings',
    title: 'Create or change an environment',
    description: `Without environmentId creates an environment of the organisation; with it and expectedVersion replaces all its settings (type cannot change, so leave it out). Needs the Admin role of the organisation. A protected one (prod, or stage with confirm) is changed only by a signed-in person, so a token is refused. Use only addresses the user gave. settings is complete, for example: ${SETTINGS}`,
    inputSchema: input(
      {
        ...ORGANIZATION,
        ...REQUEST_ID,
        environmentId: uuid('Only to change one'),
        expectedVersion: VERSION.expectedVersion,
        settings: object('All settings of the environment'),
      },
      ['organizationId', 'requestId', 'settings'],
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
    inputSchema: input({ ...ORGANIZATION, ...REQUEST_ID, ...ENVIRONMENT, ...VERSION }, [
      'organizationId',
      'requestId',
      'environmentId',
      'expectedVersion',
    ]),
    annotations: { ...adds, destructiveHint: true },
    replay: true,
    run: (lab, args) =>
      value(
        lab.api.archiveEnvironment({
          params: environmentParams(args),
          body: {
            scope: organizationScope(args),
            requestId: str(args, 'requestId'),
            expectedVersion: args.expectedVersion as number,
          },
        }),
      ),
  },
  {
    name: 'set_workspace_values',
    needs: 'settings',
    title: "Set a workspace's values",
    description:
      "Replaces what one workspace sets for an environment: values and secret references that override the organisation's. Needs the Admin role of the organisation; a protected environment needs a signed-in person.",
    inputSchema: input({ ...WORKSPACE, ...REQUEST_ID, ...ENVIRONMENT, ...VERSION, values: VALUES, secrets: SECRETS }, [
      ...WORKSPACE_IDS,
      'requestId',
      'environmentId',
      'expectedVersion',
      'values',
      'secrets',
    ]),
    annotations: alters,
    replay: true,
    run: (lab, args) =>
      value(
        lab.api.putWorkspaceValues({
          params: { ...workspaceParams(args), environmentId: str(args, 'environmentId') },
          body: {
            scope: scopeOf(args),
            requestId: str(args, 'requestId'),
            expectedVersion: args.expectedVersion as number,
            values: str(args, 'values'),
            secrets: args.secrets as never,
          },
        }),
      ),
  },
  {
    name: 'set_local_values',
    needs: 'run',
    title: 'Set your local values',
    description:
      "Replaces your own values and default agent for a local environment. They override the suite's, apply only to your runs, and workspace members can see them on those runs.",
    inputSchema: input(
      {
        ...ORGANIZATION,
        ...REQUEST_ID,
        ...ENVIRONMENT,
        ...VERSION,
        values: VALUES,
        agent: object('{"kind": "agent", "agentId": "..."}, {"kind": "label", "label": "..."}; omitted: none'),
      },
      ['organizationId', 'requestId', 'environmentId', 'expectedVersion', 'values'],
    ),
    annotations: alters,
    replay: true,
    run: (lab, args) =>
      value(
        lab.api.putLocalValues({
          params: environmentParams(args),
          body: {
            scope: organizationScope(args),
            requestId: str(args, 'requestId'),
            expectedVersion: args.expectedVersion as number,
            values: str(args, 'values'),
            agent: (args.agent ?? null) as never,
          },
        }),
      ),
  },
];

export const environmentTools: readonly Tool[] = [...readTools, ...changeTools];
