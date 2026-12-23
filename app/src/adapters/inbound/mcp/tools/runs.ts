import { exportRunScript, startRun, value } from '@beetle/contracts/api/caller';
import { REQUEST_ID, WORKSPACE, WORKSPACE_IDS, adds, alters, input, object, scopeOf, str } from './tool.js';
import { text, uuid, workspaceParams } from './tool.js';
import type { Tool } from './tool.js';

const RUN = { ...WORKSPACE, runId: uuid('Run ID') };

export const runTools: readonly Tool[] = [
  {
    name: 'start_run',
    title: 'Start a run',
    description:
      'Starts a load test of a saved revision: it sends real traffic to the target in that revision. Only test a target the user has named. Uses the workspace default engine profile and a parallel run unless told otherwise.',
    inputSchema: input(
      {
        ...WORKSPACE,
        ...REQUEST_ID,
        revisionId: uuid('Revision to run'),
        engineProfile: text('Engine profile; the workspace default when omitted'),
        budget: object('Optional limits: pids, timeoutMs, outputBytes, cpuMillis, memoryBytes'),
        executionPolicy: object('{"mode": "parallel" or "isolated", "preferIdle": boolean}'),
        note: text('Note kept with the run'),
      },
      [...WORKSPACE_IDS, 'revisionId'],
    ),
    annotations: { ...adds, openWorldHint: true },
    replay: true,
    run: (lab, args) =>
      startRun(lab.api, {
        scope: scopeOf(args),
        requestId: str(args, 'requestId'),
        revisionId: str(args, 'revisionId'),
        engineProfile: args.engineProfile as string | undefined,
        budget: args.budget as never,
        executionPolicy: args.executionPolicy as never,
        note: args.note as string | undefined,
      }),
  },
  {
    name: 'cancel_run',
    title: 'Cancel a run',
    description: 'Stops a queued or running test. Only when the user asks.',
    inputSchema: input({ ...RUN, ...REQUEST_ID }, [...WORKSPACE_IDS, 'runId']),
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
    title: 'Export a k6 script',
    description:
      'Makes a standalone k6 script of what a run executed and returns it. Sends no traffic. If the job is not ready yet, call again with the same requestId.',
    inputSchema: input({ ...RUN, ...REQUEST_ID }, [...WORKSPACE_IDS, 'runId']),
    annotations: adds,
    replay: true,
    run: (lab, args) =>
      exportRunScript(lab.api, lab.transfer, {
        scope: scopeOf(args),
        runId: str(args, 'runId'),
        requestId: str(args, 'requestId'),
        waitMs: 20_000,
      }),
  },
];
