/**
 * stopped-runs case for decision 057: the agent is killed as soon as a run is finalised, while
 * its copy release is most likely still pending, then the run is deleted publicly. The offline
 * check after every peer stops (acceptSettledOnce) requires exactly one settlement on each side.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Run } from '@beetle/contracts/api';
import { automaticSession } from '../compose/public.js';
import { value } from '../public-api.js';
import type { CaseContext } from '../stopped/case.js';
import { deleteStopped } from '../stopped/deletion.js';
import { waitActive, waitFinalised, waitTerminal } from '../stopped/history.js';
import { halt, killEngine, resume, runningEngine } from '../stopped/native.js';
import { copyReleaseFacts } from './offline.js';
import { releaseAtKill } from './values.js';

type Session = Awaited<ReturnType<typeof automaticSession>>;

async function finalisedRun(ctx: CaseContext, session: Session, out: Record<string, unknown>): Promise<Run> {
  const queued = value(
    await session.api.createRun({
      params: ctx.saved.params,
      body: {
        scope: ctx.saved.scope,
        requestId: randomUUID(),
        revisionId: ctx.saved.revision.id,
        engineProfile: 'k6-local',
        budget: ctx.budget,
        executionPolicy: { mode: 'parallel', preferIdle: false },
      },
    }),
  );
  const run = await waitActive(session, queued);
  out.attemptId = run.activeAttemptId;
  out.step = 'engine-kill';
  out.engineExitCode = await killEngine(
    ctx.f,
    run,
    ctx.installation,
    await runningEngine(ctx.f, run, ctx.installation),
  );
  out.step = 'settle';
  const settled = await waitTerminal(session, run);
  assert((await waitFinalised(session, settled)) !== null, 'Run finalisation was not observed within budget');
  return settled;
}

/** Returns the attempt for the final offline check; the run is deleted when this resolves. */
export async function killMidRelease(ctx: CaseContext, out: Record<string, unknown>): Promise<string> {
  const session = await automaticSession(ctx.f.origin, undefined, 2048);
  const settled = await finalisedRun(ctx, session, out);
  out.step = 'agent-kill';
  halt(ctx.f, 'agent');
  halt(ctx.f, 'backend');
  const [atKill] = copyReleaseFacts(ctx.f, ctx.installation, [settled.activeAttemptId]);
  // Timing decides what was interrupted; any of the three must still settle exactly once.
  out.releaseAtKill = releaseAtKill(atKill!);
  out.backendRestartMs = await resume(ctx.f, 'backend', ctx.installation, session);
  out.agentRestartMs = await resume(ctx.f, 'agent', ctx.installation, session);
  out.step = 'deletion';
  const deletion: Record<string, unknown> = {};
  out.deletion = deletion;
  await deleteStopped(ctx.f.origin, settled, deletion);
  out.step = 'deleted';
  return settled.activeAttemptId;
}
