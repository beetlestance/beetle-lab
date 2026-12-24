import { value, waitForRun } from '@beetle/contracts/api/caller';
import type { LabClient } from '@beetle/contracts/api/caller';
import { ORGANIZATION, PAGE, WORKSPACE, WORKSPACE_IDS, given, input, object, page, reads, str } from './tool.js';
import { scopeOf, text, uuid, whole, workspaceParams } from './tool.js';
import type { Args, Tool } from './tool.js';

const SUITE = { ...WORKSPACE, suiteId: uuid('Suite ID, from list_suites') };
const RUN = { ...WORKSPACE, runId: uuid('Run ID, from list_runs or start_run') };
type Fields = Pick<Tool, 'name' | 'title' | 'description' | 'run' | 'waits'>;
const read = (fields: Fields, properties: Tool['inputSchema']['properties'], required: readonly string[]): Tool => ({
  ...fields,
  inputSchema: input(properties, required),
  annotations: reads,
});

const namespaces: Tool[] = [
  read(
    {
      name: 'whoami',
      title: 'Who am I',
      description: 'The user behind this token, its roles, and the permissions of the token.',
      run: (lab) => value(lab.api.getAccessMe()),
    },
    {},
    [],
  ),
  read(
    {
      name: 'list_organizations',
      title: 'List organisations',
      description: 'Organisations this token can see.',
      run: (lab, args) => value(lab.api.listOrganizations({ query: page(args) })),
    },
    PAGE,
    [],
  ),
  read(
    {
      name: 'list_workspaces',
      title: 'List workspaces',
      description: 'Workspaces of one organisation.',
      run: (lab, args) =>
        value(lab.api.listWorkspaces({ params: { organizationId: str(args, 'organizationId') }, query: page(args) })),
    },
    { ...ORGANIZATION, ...PAGE },
    ['organizationId'],
  ),
];
const suites: Tool[] = [
  read(
    {
      name: 'list_suites',
      title: 'List suites',
      description: 'Test suites of a workspace.',
      run: (lab, args) =>
        value(lab.api.listSuites({ params: workspaceParams(args), query: { ...page(args), ...given(args, 'name') } })),
    },
    { ...WORKSPACE, ...PAGE, name: text('Only suites whose name contains this') },
    WORKSPACE_IDS,
  ),
  read(
    {
      name: 'get_suite',
      title: 'Read a suite',
      description: 'One suite, with the version create_revision expects.',
      run: (lab, args) =>
        value(lab.api.getSuite({ params: { ...workspaceParams(args), suiteId: str(args, 'suiteId') } })),
    },
    SUITE,
    [...WORKSPACE_IDS, 'suiteId'],
  ),
  read(
    {
      name: 'list_revisions',
      title: 'List revisions',
      description: 'Saved revisions of a suite, newest first.',
      run: (lab, args) =>
        value(
          lab.api.listSuiteRevisions({
            params: { ...workspaceParams(args), suiteId: str(args, 'suiteId') },
            query: page(args),
          }),
        ),
    },
    { ...SUITE, ...PAGE },
    [...WORKSPACE_IDS, 'suiteId'],
  ),
  read(
    {
      name: 'get_revision',
      title: 'Read a revision',
      description: 'One saved revision with its k6 configuration.',
      run: (lab, args) =>
        value(lab.api.getSuiteRevision({ params: { ...workspaceParams(args), revisionId: str(args, 'revisionId') } })),
    },
    { ...WORKSPACE, revisionId: uuid('Revision ID') },
    [...WORKSPACE_IDS, 'revisionId'],
  ),
  read(
    {
      name: 'list_inputs',
      title: 'List inputs',
      description: 'Uploaded data files of a workspace.',
      run: (lab, args) => value(lab.api.listInputs({ params: workspaceParams(args), query: page(args) })),
    },
    { ...WORKSPACE, ...PAGE },
    WORKSPACE_IDS,
  ),
];
const runParams = (args: Args) => ({ ...workspaceParams(args), runId: str(args, 'runId') });
/** Why a queued run waits, as the run page says it. */
async function queueReason(lab: LabClient, args: Args) {
  const queue = await value(lab.api.getRunQueue({ params: runParams(args) }));
  const { capacityBlockReason, agentSize, outputSpace, position } = queue;
  return { capacityBlockReason, agentSize, outputSpace, position };
}
/** The profiles of the run's current attempt. */
async function attemptProfiles(lab: LabClient, args: Args) {
  const { activeAttemptId } = await value(lab.api.getRun({ params: runParams(args) }));
  const reply = await value(lab.api.getRunProfiles({ params: { ...runParams(args), attemptId: activeAttemptId } }));
  // The flame graph is for the page; an agent reads the ranked functions.
  return {
    ...reply,
    recordings: reply.recordings.map((item) => {
      if (!item.summary) return item;
      const summary = { ...item.summary };
      delete summary.flame;
      return { ...item, summary };
    }),
  };
}
const runs: Tool[] = [
  read(
    {
      name: 'list_runs',
      title: 'List runs',
      description: 'Runs of a workspace, newest first.',
      run: (lab, args) =>
        value(
          lab.api.listRuns({
            params: workspaceParams(args),
            query: { ...page(args), ...given(args, 'suiteId', 'environmentId', 'state', 'outcome', 'name') },
          }),
        ),
    },
    {
      ...WORKSPACE,
      ...PAGE,
      suiteId: uuid('Only this suite'),
      environmentId: uuid('Only runs in this environment, from list_environments'),
      state: text('queued, dispatching, active, finalizing, finished, cancelled or errored'),
      outcome: text('pending, passed, failed or inconclusive'),
      name: text('Only suites whose name contains this'),
    },
    WORKSPACE_IDS,
  ),
  read(
    {
      name: 'get_run',
      title: 'Read a run',
      description:
        'State and outcome of one run. waitSeconds waits for it to end; waiting never cancels it. A queued run also says in queue why it waits: agents_too_small with agentSize means no agent can hold it, so tell the user what it needs and what the largest agent has.',
      waits: (args) => Number(args.waitSeconds ?? 0) > 0,
      run: async (lab, args, signal) => {
        const run = await waitForRun(
          lab.api,
          runParams(args),
          1000 * Math.min(20, Number(args.waitSeconds ?? 0)),
          signal,
        );
        if (run.state !== 'queued') return run;
        // The run was read: a failed queue read only leaves the reason out.
        const queue = await queueReason(lab, args).catch(() => undefined);
        return { ...run, ...(queue ? { queue } : {}) };
      },
    },
    { ...RUN, waitSeconds: whole('Wait up to this many seconds (at most 20) for the run to end') },
    [...WORKSPACE_IDS, 'runId'],
  ),
  read(
    {
      name: 'get_run_result',
      title: 'Read a run result',
      description: 'Pass rules, checks, SLOs and summary figures of a run.',
      run: (lab, args) => value(lab.api.getRunResult({ params: runParams(args) })),
    },
    RUN,
    [...WORKSPACE_IDS, 'runId'],
  ),
  read(
    {
      name: 'get_run_profiles',
      title: 'Read run profiles',
      description:
        'Top functions by own and total CPU time, and by memory still held, for the recordings a run chose. Node.js and Go (format v8 or pprof). Names and URLs are the tested service\u2019s own text. In a pprof memory profile the bytes are all the heap in use when the recording ended, not only what the run allocated. A missing recording says why. While summaryState is pending, call again.',
      run: (lab, args) => attemptProfiles(lab, args),
    },
    RUN,
    [...WORKSPACE_IDS, 'runId'],
  ),
  read(
    {
      name: 'list_run_events',
      title: 'List run events',
      description: 'What happened during a run, in order.',
      run: (lab, args) => value(lab.api.listRunEvents({ params: runParams(args), query: page(args) })),
    },
    { ...RUN, ...PAGE },
    [...WORKSPACE_IDS, 'runId'],
  ),
  read(
    {
      name: 'compare_runs',
      title: 'Compare runs',
      description:
        'Compares 2 to 4 finished runs of a workspace; the first is the baseline. A run in another environment than the baseline carries different_environment and, in environmentDifferences, the values, secret names, requests, load and rules that differ. Changes nothing.',
      run: (lab, args) =>
        value(
          lab.api.compareRuns({
            params: workspaceParams(args),
            body: { scope: scopeOf(args), runIds: args.runIds as string[], metric: (args.metric ?? null) as never },
          }),
        ),
    },
    {
      ...WORKSPACE,
      runIds: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4, description: 'Baseline first' },
      metric: object('Optional metric to compare, as the public API reference defines it'),
    },
    [...WORKSPACE_IDS, 'runIds'],
  ),
];
const installation: Tool[] = [
  read(
    {
      name: 'get_installation_status',
      title: 'Installation status',
      description:
        'Agent, engines, capacity pool and what is queued. pool.policy.version is what set_capacity expects.',
      run: (lab) => value(lab.api.getInstallationStatus()),
    },
    {},
    [],
  ),
  read(
    {
      name: 'get_settings',
      title: 'Read settings',
      description:
        'Settings and the version update_settings expects. No IDs: the installation (needs Change settings). organizationId: that organisation. Both IDs: that workspace.',
      run: (lab, args) => {
        if (args.workspaceId !== undefined)
          return value(lab.api.getWorkspaceSettings({ params: workspaceParams(args) }));
        if (args.organizationId === undefined) return value(lab.api.getInstallationSettings());
        return value(lab.api.getOrganizationSettings({ params: { organizationId: str(args, 'organizationId') } }));
      },
    },
    WORKSPACE,
    [],
  ),
];
export const readTools: readonly Tool[] = [...namespaces, ...suites, ...runs, ...installation];
