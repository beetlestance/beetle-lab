/** One stopped-run case: a real k6 run, a real kill and restart, an outside fault, then public reads. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Run } from '@beetle/contracts/api';
import type { DockerTransport } from '../../../../agent/src/backends/docker/index.js';
import type { Fixture } from '../compose/fixture.js';
import { automaticSession } from '../compose/public.js';
import type { saveRevision } from '../public-api.js';
import { value } from '../public-api.js';
import { record } from '../../resources/values.js';
import type { FileFault, StoppedCase } from './cases.js';
import { readHistory, waitActive, waitFinalised, waitTerminal } from './history.js';
import type { HistoryRead } from './history.js';
import { liveReads } from './measure.js';
import type { Engine } from './native.js';
import { halt, killEngine, outputEffect, resume, runningEngine } from './native.js';
import { agentCustody, historyFault } from './offline.js';
import { acceptCase, slotWindows } from './expect.js';

type Session = Awaited<ReturnType<typeof automaticSession>>;
export interface CaseContext {
  readonly f: Fixture;
  readonly installation: string;
  readonly saved: Awaited<ReturnType<typeof saveRevision>>;
  readonly budget: Run['budget'];
  readonly transport: DockerTransport;
}
export type CaseRecord = Record<string, unknown>;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const fileFaults = new Set<string>(['unlink-slots', 'truncate-data', 'corrupt-index', 'foreign-slots', 'tear-newest']);

/** Waits until both slots hold distinct verified-checksum checkpoints (two 5 s writer turns). */
async function checkpoints(ctx: CaseContext, engine: Engine) {
  const deadline = performance.now() + 90000;
  for (let n = 0; n < 90 && performance.now() < deadline; n++) {
    const windows = slotWindows(record(outputEffect(ctx.f, ctx.installation, engine, 'probe')).after);
    if (windows.length === 2 && windows[0]! > windows[1]! && windows[1]! > 0) return windows;
    await sleep(1000);
  }
  throw Error('Two checkpoint writes were not observed within budget');
}

async function start(ctx: CaseContext, session: Session): Promise<Run> {
  return value(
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
}

function historyFacts(first: HistoryRead, second: HistoryRead) {
  return {
    status: first.status,
    code: first.code,
    bytes: first.bytes,
    windows: first.history?.prefix.windows ?? null,
    samples: first.history?.samples.length ?? null,
    sampled: first.history?.sampled ?? null,
    archiveBytes: first.history ? archiveTotal(first) : null,
    stable: first.status === second.status && first.digest === second.digest && first.bytes === second.bytes,
  };
}
const archiveTotal = (read: HistoryRead) =>
  read.history!.prefix.data.bytes + read.history!.prefix.index.bytes + (read.history!.prefix.target?.data.bytes ?? 0);

/** Agent restarted with the abort installed: no commit may land, then the clean restart commits once. */
async function journalAbort(ctx: CaseContext, session: Session, run: Run, out: CaseRecord) {
  const windowMs = 20000;
  out.step = 'fault-window';
  const unrefunded = await waitFinalised(session, run, windowMs);
  assert(unrefunded === null || unrefunded >= run.budget.outputBytes, 'Run finalised while its history write failed');
  halt(ctx.f, 'agent');
  const [during] = agentCustody(ctx.f, ctx.installation, [run.activeAttemptId]);
  assert(during);
  out.faultWindow = {
    windowMs,
    finalised: false,
    unrefundedBytes: unrefunded,
    closures: during.absenceClosures + during.deliveryClosures,
    observations: during.observations.length,
  };
  assert.equal(during.absenceClosures + during.deliveryClosures, 0, 'Absence committed without its history');
  assert.equal(during.observations.length, 0);
  historyFault(ctx.f, ctx.installation, run.activeAttemptId, 'remove');
  out.secondRestartMs = await resume(ctx.f, 'agent', ctx.installation, session);
}

async function stopAndFault(ctx: CaseContext, c: StoppedCase, run: Run, engine: Engine, out: CaseRecord) {
  if (c.down) halt(ctx.f, c.down);
  out.step = 'engine-kill';
  out.engineExitCode = await killEngine(ctx.f, run, ctx.installation, engine);
  const op = c.fault && fileFaults.has(c.fault) ? (c.fault as FileFault) : 'probe';
  out.step = 'fault';
  const effect = outputEffect(ctx.f, ctx.installation, engine, op);
  out.slotsAtStop = slotWindows(effect.before);
  out.slotsAfterFault = slotWindows(effect.after);
  if (c.fault === 'journal-abort') historyFault(ctx.f, ctx.installation, run.activeAttemptId, 'install');
  // The agent may close its absence while the backend is down; the backend's receipt cannot exist.
  if (c.down === 'backend') await sleep(10000);
}

export async function runCase(ctx: CaseContext, c: StoppedCase, out: CaseRecord): Promise<Run> {
  const session = await automaticSession(ctx.f.origin, undefined, 2048);
  out.step = 'active';
  const queued = await start(ctx, session);
  const run = await waitActive(session, queued);
  out.attemptId = run.activeAttemptId;
  const engine = await runningEngine(ctx.f, run, ctx.installation);
  out.step = 'checkpoints';
  out.slotsBeforeStop = await checkpoints(ctx, engine);
  if (c.id === 'engine-stop') {
    out.step = 'live-reads';
    const agent = ctx.f.compose('ps', '-q', 'agent');
    const options = { session, origin: ctx.f.origin, run, transport: ctx.transport, agent };
    out.liveReads = await liveReads(options, (rows) => (out.liveReads = rows));
  }
  await stopAndFault(ctx, c, run, engine, out);
  if (c.down) out.restartMs = await resume(ctx.f, c.down, ctx.installation, session);
  if (c.fault === 'journal-abort') await journalAbort(ctx, session, run, out);
  out.step = 'settle';
  const resumed = performance.now();
  const settled = await waitTerminal(session, run);
  out.run = { state: settled.state, outcome: settled.outcome, reason: settled.reason };
  out.retainedLogicalBytes = await waitFinalised(session, settled);
  out.finalisedMs = Math.ceil(performance.now() - resumed);
  assert(out.retainedLogicalBytes !== null, 'Run finalisation was not observed within budget');
  const first = await readHistory(session, ctx.f.origin, settled, 'stopped-history');
  const second = await readHistory(session, ctx.f.origin, settled, 'stopped-history');
  out.history = historyFacts(first, second);
  out.step = 'read';
  acceptCase(c, out);
  return settled;
}
