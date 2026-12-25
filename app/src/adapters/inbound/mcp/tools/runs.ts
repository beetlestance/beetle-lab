import { exportRunScript, startRun, value } from '@beetle/contracts/api/caller';
import { REQUEST_ID, WORKSPACE, WORKSPACE_IDS, adds, alters, input, object, reads, scopeOf, str } from './tool.js';
import { text, uuid, whole, workspaceParams } from './tool.js';
import { ToolRefusal } from './tool.js';
import type { Tool } from './tool.js';

const RUN = { ...WORKSPACE, runId: uuid('Run ID') };
/** Kept well inside a tool result's bound, also once quoted as JSON. */
const PART = 70_000;

function part(script: string, offset: number) {
  if (offset >= script.length)
    throw new ToolRefusal(`offset ${offset} is past the end of the script, which has ${script.length} characters`);
  let end = Math.min(script.length, offset + PART);
  while (JSON.stringify(script.slice(offset, end)).length > PART) end = offset + Math.floor((end - offset) * 0.8);
  // Never between the two halves of one character.
  if (end < script.length && /[\uD800-\uDBFF]/.test(script.charAt(end - 1))) end -= 1;
  return {
    script: script.slice(offset, end),
    offset,
    scriptLength: script.length,
    ...(end < script.length ? { nextOffset: end } : {}),
  };
}

export const runTools: readonly Tool[] = [
  {
    name: 'start_run',
    needs: 'run',
    title: 'Start a run',
    description:
      "Starts a load test of a saved revision: it sends real traffic to the target in that revision, or for a revision with environments to the chosen environment's address (see preview_run). Only test a target the user has named. A protected environment refuses personal tokens and sign-in connections; only a provider token of a service account that an Owner or Admin allowed there may start one, with expectedDigest from preview_run, and one such run at a time per environment. Uses the workspace default engine profile and a parallel run unless told otherwise. Leave budget out: limits are sized from the plan and the suite's runs, and the reply's sizing says where each came from and warns of anything that may fall short. A local address such as host.docker.internal means the machine of the agent that runs it: to test the user's own machine, name their agent in runOn (list_run_agents).",
    inputSchema: input(
      {
        ...WORKSPACE,
        ...REQUEST_ID,
        revisionId: uuid('Revision to run'),
        environmentId: uuid('Required for a revision with environments, and only then; ask the user which'),
        expectedDigest: text('digest from preview_run: the run is refused if anything changed since'),
        engineProfile: text('Engine profile; the workspace default when omitted'),
        budget: object('Optional limits: pids, timeoutMs, outputBytes, cpuMillis, memoryBytes'),
        executionPolicy: object('{"mode": "parallel" or "isolated", "preferIdle": boolean}'),
        note: text('Note kept with the run'),
        runOn: object(
          'Which agent: {"kind": "agent", "agentId": "..."}, {"kind": "label", "label": "..."} or {"kind": "any"}. Omitted: the suite\'s default',
        ),
        recordings: object(
          '{"cpuProfile": boolean, "memoryProfile": boolean}: record inside the service, only for paths the revision configures and only when the user asks. See get_run_profiles. "heapSnapshot" copies the service\u2019s memory, secrets included: set it only when the user asks for a heap snapshot by name. A prod environment, and a host that one names, never gives one: see snapshotRefusal in preview_run.',
        ),
      },
      [...WORKSPACE_IDS, 'requestId', 'revisionId'],
    ),
    annotations: { ...alters, openWorldHint: true },
    replay: true,
    run: (lab, args) =>
      startRun(lab.api, {
        scope: scopeOf(args),
        requestId: str(args, 'requestId'),
        revisionId: str(args, 'revisionId'),
        environmentId: args.environmentId as string | undefined,
        expectedDigest: args.expectedDigest as string | undefined,
        engineProfile: args.engineProfile as string | undefined,
        budget: args.budget as never,
        executionPolicy: args.executionPolicy as never,
        note: args.note as string | undefined,
        runOn: args.runOn as never,
        recordings: args.recordings as never,
      }),
  },
  {
    name: 'list_run_agents',
    needs: 'read',
    title: 'List agents a run can use',
    description:
      "The agents the token's owner may name in start_run for this workspace: the shared ones and their personal ones, with state and labels. A personal agent takes only runs that name it.",
    inputSchema: input(WORKSPACE, [...WORKSPACE_IDS]),
    annotations: reads,
    run: (lab, args) => value(lab.api.listRunAgents({ params: workspaceParams(args) })),
  },
  {
    name: 'cancel_run',
    needs: 'run',
    title: 'Cancel a run',
    description: 'Stops a queued or running test. Only when the user asks.',
    inputSchema: input({ ...RUN, ...REQUEST_ID }, [...WORKSPACE_IDS, 'requestId', 'runId']),
    annotations: alters,
    replay: true,
    run: (lab, args) =>
      value(
        lab.api.cancelRun({
          params: { ...workspaceParams(args), runId: str(args, 'runId') },
          body: { scope: scopeOf(args), requestId: str(args, 'requestId') },
        }),
      ),
  },
  {
    name: 'export_script',
    needs: 'run',
    title: 'Export a k6 script',
    description:
      'Makes a standalone k6 script of what a run executed and returns it. Sends no traffic. If the job is not ready yet, call again with the same requestId. A long script comes in parts: while the reply has nextOffset, call again with the same requestId and offset set to it, and join the parts in order. download is the API path of the whole file.',
    inputSchema: input({ ...RUN, ...REQUEST_ID, offset: whole('nextOffset of the previous part; 0 when omitted') }, [
      ...WORKSPACE_IDS,
      'requestId',
      'runId',
    ]),
    annotations: adds,
    replay: true,
    waits: () => true,
    run: async (lab, args, signal) => {
      const { script, contentPath, job } = await exportRunScript(lab.api, lab.transfer, {
        scope: scopeOf(args),
        runId: str(args, 'runId'),
        requestId: str(args, 'requestId'),
        waitMs: 20_000,
        signal,
      });
      if (script === undefined) return { job };
      return { job, download: contentPath, ...part(script, Number(args.offset ?? 0)) };
    },
  },
];
