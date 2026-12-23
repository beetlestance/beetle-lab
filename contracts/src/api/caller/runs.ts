import type { ApiClient } from '../client/types.js';
import type { CreateRunRequest, Run, WorkspaceScope } from '../generated/types.js';
import { value } from './failure.js';

export interface StartRun {
  readonly scope: WorkspaceScope;
  /** The same ID with the same choices returns the same run; it never starts a second one. */
  readonly requestId: string;
  readonly revisionId: string;
  /** For a revision with environments. */
  readonly environmentId?: string | undefined;
  /** The preview's digest; a protected environment needs it. */
  readonly expectedDigest?: string | undefined;
  readonly engineProfile?: string | undefined;
  readonly budget?: CreateRunRequest['budget'] | undefined;
  readonly executionPolicy?: CreateRunRequest['executionPolicy'] | undefined;
  readonly note?: string | undefined;
  /** Decision 083: which agent runs it; the suite's default when omitted. */
  readonly runOn?: CreateRunRequest['runOn'] | undefined;
  readonly recordings?: CreateRunRequest['recordings'] | undefined;
}
const workspaceParams = ({ organizationId, workspaceId }: WorkspaceScope) => ({ organizationId, workspaceId });

/** `createRun`, taking the workspace's default engine profile when the caller names none. */
export async function startRun(api: ApiClient, run: StartRun): Promise<Run> {
  const params = workspaceParams(run.scope);
  const engineProfile =
    run.engineProfile ?? (await value(api.getWorkspaceSettings({ params }))).effective.runDefaults.engineProfile.value;
  const body: CreateRunRequest = {
    scope: run.scope,
    requestId: run.requestId,
    revisionId: run.revisionId,
    engineProfile,
    executionPolicy: run.executionPolicy ?? { mode: 'parallel', preferIdle: false },
    ...(run.environmentId === undefined ? {} : { environmentId: run.environmentId }),
    ...(run.expectedDigest === undefined ? {} : { expectedDigest: run.expectedDigest }),
    ...(run.budget === undefined ? {} : { budget: run.budget }),
    ...(run.note === undefined ? {} : { note: run.note }),
    ...(run.runOn === undefined ? {} : { runOn: run.runOn }),
    ...(run.recordings === undefined ? {} : { recordings: run.recordings }),
  };
  return value(api.createRun({ params, body }));
}

const ENDED: ReadonlySet<Run['state']> = new Set(['finished', 'cancelled', 'errored']);
/** Resolves after `ms`, or as soon as the caller gives up. */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** Reads a run until it ends or the wait is over, whichever comes first. A wait never cancels the run. */
export async function waitForRun(
  api: ApiClient,
  params: { organizationId: string; workspaceId: string; runId: string },
  waitMs: number,
  signal?: AbortSignal,
): Promise<Run> {
  const deadline = Date.now() + waitMs;
  let run = await value(api.getRun({ params }));
  while (!ENDED.has(run.state) && Date.now() < deadline && !signal?.aborted) {
    await pause(Math.min(1000, Math.max(250, deadline - Date.now())), signal);
    if (signal?.aborted) break;
    run = await value(api.getRun({ params }));
  }
  return run;
}
