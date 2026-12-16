import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { ApiClient, Run, SuiteRevision } from '@beetle/contracts/api';
import { captureBundle } from '../../../delivery/bundle.js';
import { readDeliveryJson } from '../../../delivery/files.js';
import { request } from '../../../../agent/test/container/docker.js';
import { fixture } from '../compose/fixture.js';
import type { Fixture } from '../compose/fixture.js';
import { automaticSession, readReadyPublic } from '../compose/public.js';
import { agentState, captureContainers, cleanup, failureText, writeFailureEvidence } from '../compose/evidence.js';
import { saveRevision, value } from '../public-api.js';
import { AgentVolume } from './agent-volume.js';
import {
  agentHealth,
  containerFacts,
  deferralHeld,
  LONG_STALL_MIN_MS,
  outputFits,
  SHORT_STALL_MS,
  SMALL_OUTPUT_BYTES,
  stallEvents,
  stallSuite,
  stoppedIncomplete,
  survivedShort,
  unchanged,
} from './agent-stall-values.js';
import type { ContainerFacts, QueueSample } from './agent-stall-values.js';
import { assertNoOutputWait, offeredPassed, queueReasons, queueSample, runState } from './agent-stall-queue.js';

/**
 * Agent-side native stall (decisions 042 and 052). Only the agent's staging, on its own
 * device-mapper device (agent-volume.ts), is suspended, twice, while runs are active.
 * Short stall (15 s, inside the 30 s grace): the 90 s survivor, the only active run, keeps
 * running and finishes passed; the 270 s active run starts after it. The survivor and the offered
 * run ask for 8 MiB of output, so the offered run fits the 128 MiB output pool beside the long
 * run's 64 MiB hold and the kept survivor copy. Long stall (past the grace): the agent must report
 * `storage_stalled` on `/healthz`, answer a new original with its 429 `budget_unavailable`
 * (retry `transport`) and leave a newly queued run waiting; once the grace runs out it stops the
 * active run with `artifact_incomplete` (outputs collection). After resume the stall clears,
 * that run ends errored with that reason, the queued run passes and no container has exited or
 * restarted. Linux and root only; no user installation or filesystem is touched.
 */
const [bundlePath, output, context = 'default', extra] = process.argv.slice(2);
assert(bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra);
assert(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(context));
assert(/^v24\./.test(process.version) && process.platform === 'linux' && process.getuid?.() === 0);
const evidence: string = output;
const bundle = captureBundle(await readDeliveryJson(bundlePath));
const roles = ['frontend', 'backend', 'agent', 'installer', 'engine', 'export'] as const;
process.env.BEETLE_QUALIFICATION_REVISION = bundle.revision;
await mkdir(evidence, { mode: 0o700 });
const f = await fixture([...roles.map((role) => bundle.references[role]), context], 2048, { recursiveData: true });
const volume = new AgentVolume(evidence);
const results: Record<string, unknown> = {};
let status = 'failed';
let phase = 'setup';
let cleanupVerified = false;
let installation: string | undefined;
let holder: string | undefined;
const now = () => performance.now();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(deadlineMs: number, what: string, probe: () => Promise<T | undefined> | T | undefined) {
  const end = now() + deadlineMs;
  for (;;) {
    const found = await probe();
    if (found !== undefined) return found;
    assert(now() < end, `${what} deadline`);
    await pause(1000);
  }
}
/** The agent's `/healthz`, read from the backend container over the private control network. */
function health(): unknown {
  const id = f.compose('ps', '-q', 'backend');
  assert.match(id, /^[a-f0-9]{64}$/);
  const program =
    "fetch('http://agent:4312/healthz',{signal:AbortSignal.timeout(3000)}).then(async r=>{const t=await r.text();console.log(JSON.stringify({status:r.status,body:t.length<=2048?JSON.parse(t):null}))}).catch(()=>console.log('{\"status\":null}'))";
  return f.docker.json(['exec', '--user', '1000:1000', id, 'node', '-e', program]);
}
function containers(): Record<'agent' | 'backend', ContainerFacts> {
  const facts = (service: string) => {
    const id = f.compose('ps', '-q', service);
    assert.match(id, /^[a-f0-9]{64}$/);
    return containerFacts(f.docker.json<unknown[]>(['inspect', id])[0]);
  };
  return { agent: facts('agent'), backend: facts('backend') };
}
/** Device numbers inside the containers: only the agent's staging is on the stalled device. */
async function placement(f: Fixture) {
  const program =
    "const fs=require('node:fs');console.log(JSON.stringify(process.argv.slice(1).map(p=>fs.statSync(p).dev)))";
  const read = (service: string, paths: string[]) =>
    f.docker.json<number[]>([
      'exec',
      '--user',
      '1000:1000',
      f.compose('ps', '-q', service),
      'node',
      '-e',
      program,
      ...paths,
    ]);
  const [staging, journal] = read('agent', [join(f.home, 'data/agent/staging'), join(f.home, 'data/agent/journal')]);
  const [backend] = read('backend', [join(f.home, 'data/backend')]);
  const device = await volume.dev();
  assert(
    staging === device && journal !== device && backend !== device,
    `only agent staging may be on the device: ${JSON.stringify({ staging, journal, backend, device })}`,
  );
  return { agentStagingOnDevice: true, journalOnDevice: false, backendOnDevice: false };
}
/** A fresh structurally valid original, sent to the agent directly as the backend would. */
async function offerProbe(authority: string) {
  const offer = JSON.parse(await readFile('contracts/fixtures/valid/offer.json', 'utf8')) as Record<string, string>;
  offer.attemptId = randomUUID();
  const reply = request(f.docker, {
    agent: f.agent,
    credentialFile: join(f.home, 'data/config/agent-token'),
    user: '1000:1000',
    method: 'PUT',
    path: `/runner/v1/attempts/${offer.attemptId}`,
    headers: {
      'content-type': 'application/json',
      'x-beetle-organization-id': offer.organizationId!,
      'x-beetle-workspace-id': offer.workspaceId!,
      'x-beetle-generation': '1',
      'x-beetle-journal-authority': authority,
    },
    body: offer,
  });
  const body = JSON.parse(reply.body) as { reason?: unknown; retry?: unknown };
  return { status: reply.status, reason: body.reason, retry: body.retry };
}
async function finishedPassed(api: ApiClient, run: Run, deadlineMs: number, what: string) {
  const done = await until(deadlineMs, what, async () => {
    const current = await runState(api, run);
    return ['finished', 'cancelled', 'errored'].includes(current.state) ? current : undefined;
  });
  assert.equal(done.state, 'finished', `${what} ended ${done.state}`);
  assert.equal(done.outcome, 'passed', `${what} outcome ${String(done.outcome)}`);
  return { state: done.state, outcome: done.outcome };
}
/** Keeps one live-history read of the active run in flight until the agent reports the stall. */
async function triggerStall(api: ApiClient, run: Run): Promise<number> {
  const started = now();
  const params = {
    organizationId: run.scope.organizationId,
    workspaceId: run.scope.workspaceId,
    runId: run.id,
    attemptId: run.activeAttemptId!,
  };
  await until(75_000, 'agent storage_stalled', async () => {
    if (agentHealth(health()) === 'stalled') return true;
    void api.getRunLiveHistory({ params, signal: AbortSignal.timeout(2000) }).catch(() => undefined);
    await pause(4000);
    return undefined;
  });
  return Math.round((now() - started) / 1000);
}

console.log(JSON.stringify({ state: 'started', root: f.root, project: f.project, origin: f.origin }));
try {
  // Provision only, so the agent first starts with its staging already on the device.
  const provisioned = f.composeWithin(300_000, 'run', '--rm', 'setup').split('\n').at(-1) ?? '';
  results.setup = (JSON.parse(provisioned) as { status?: unknown }).status;
  // Docker unmounts the data volume whenever no container holds it, and with it the device under
  // staging (the setup container exits before the agent starts). An idle holder keeps it mounted.
  holder = f
    .compose('run', '-d', '--no-deps', '--entrypoint', 'node', 'setup', '-e', 'setTimeout(()=>{},3600000)')
    .trim();
  phase = 'agent-volume';
  await volume.create();
  await volume.adopt(join(f.home, 'data/agent/staging'));
  phase = 'compose-up';
  f.compose('up', '-d', '--no-build');
  const client = await automaticSession(f.origin, undefined, 4096);
  const settings = await readReadyPublic((signal) => client.api.getInstallationSettings({ signal }));
  installation = settings.id;
  const authority = agentState(f).journalAuthority;
  results.placement = await placement(f);
  const before = containers();

  phase = 'suites';
  const source = JSON.parse(
    await readFile('contracts/fixtures/api/valid/suite-revision.json', 'utf8'),
  ) as SuiteRevision;
  const saved = await saveRevision(client.api, { offer: { config: stallSuite(source.config, 'long') } });
  const revisionIn = async (name: string, kind: 'survivor' | 'short') => {
    const suite = value(
      await client.api.createSuite({
        params: saved.params,
        body: { scope: saved.scope, requestId: randomUUID(), name },
      }),
    );
    return value(
      await client.api.createSuiteRevision({
        params: { ...saved.params, suiteId: suite.id },
        body: {
          scope: saved.scope,
          requestId: randomUUID(),
          expectedVersion: suite.version,
          engineId: 'k6',
          configVersion: 1,
          // Another host name for the same synthetic target: decision 036 never runs two charged
          // runs against one service. The survivor has finished before the offered run is created.
          config: { ...stallSuite(source.config, kind), target: 'http://synthetic-target:8080' },
        },
      }),
    );
  };
  const short = await revisionIn('Offered during a stall', 'short');
  const survivorRevision = await revisionIn('Survives a short stall', 'survivor');
  const defaults = settings.values.runDefaults.budget;
  // Decision 036 ignores CPU and memory in the request but honours its output budget. Manual
  // retention keeps every run's agent output, so the offered run must fit beside the long run's
  // whole hold and the survivor's copy; #103's case gave all three 64 MiB and it never did.
  const small = { ...defaults, outputBytes: SMALL_OUTPUT_BYTES };
  const ledger = { pool: settings.values.pool.outputBytes, long: defaults.outputBytes, survivor: small.outputBytes };
  results.outputLedger = { ...ledger, offered: small.outputBytes };
  assert(
    outputFits({ ...ledger, offered: small.outputBytes }),
    `the offered run cannot fit: ${JSON.stringify(ledger)}`,
  );
  const create = async (revisionId: string, budget = defaults) =>
    value(
      await client.api.createRun({
        params: saved.params,
        body: {
          scope: saved.scope,
          requestId: randomUUID(),
          revisionId,
          engineProfile: 'k6-local',
          budget,
          executionPolicy: { mode: 'parallel', preferIdle: false },
        },
      }),
    );
  const started = async (run: Run, what: string) =>
    until(90_000, what, async () => {
      const current = await runState(client.api, run);
      return current.state === 'active' && current.activeAttemptId ? current : undefined;
    });
  // One charged run at a time: the backend sizes each run from the organisation's capacity
  // (decision 036), so a second run on a 4-CPU runner waits for a slot. The survivor runs first.
  const survivor = await started(await create(survivorRevision.id, small), 'survivor run');
  await pause(20_000);

  phase = 'short-stall';
  await volume.suspend();
  const shortFrom = now();
  const shortSamples: { survivor: string }[] = [];
  while (now() - shortFrom < SHORT_STALL_MS) {
    shortSamples.push({ survivor: (await runState(client.api, survivor)).state });
    await pause(1000);
  }
  volume.resume();
  const shortMs = Math.round(now() - shortFrom);
  results.shortStall = { ms: shortMs, samples: shortSamples.length, health: agentHealth(health()) };
  assert(survivedShort(shortSamples, shortMs), `the short stall (${shortMs} ms) ended the survivor`);
  results.survivorRun = await finishedPassed(client.api, survivor, 180_000, 'survivor run');

  phase = 'active-run';
  const running = await started(await create(saved.revision.id), 'active run');
  // Let the engine write about 30 s of live history, so its first pages are written back.
  const historyParams = { ...saved.params, runId: running.id, attemptId: running.activeAttemptId! };
  await pause(30_000);
  value(await client.api.getRunLiveHistory({ params: historyParams }));

  phase = 'stall';
  await volume.suspend();
  const longFrom = now();
  results.secondsToStalled = await triggerStall(client.api, running);
  results.offerWhileStalled = await offerProbe(authority);
  assert.deepEqual(results.offerWhileStalled, { status: 429, reason: 'budget_unavailable', retry: 'transport' });

  phase = 'deferral';
  const offered = await create(short.id, small);
  const samples: { active: string; offered: string; health: string }[] = [];
  const queue: QueueSample[] = [];
  for (let n = 0; n < 10; n++) {
    samples.push({
      active: (await runState(client.api, running)).state,
      offered: (await runState(client.api, offered)).state,
      health: agentHealth(health()),
    });
    queue.push(await queueSample(client.api, offered));
    await pause(500);
  }
  results.deferral = {
    samples: samples.length,
    offered: [...new Set(samples.map((s) => s.offered))],
    ...queueReasons(queue),
  };
  assert(deferralHeld(samples), 'the offered run must wait and the active run not end while stalled');
  assertNoOutputWait(queue);
  // Past the grace, whatever the detection took, so the long stall is a long one.
  await pause(Math.max(0, LONG_STALL_MIN_MS - (now() - longFrom)));
  results.longStallSeconds = Math.round((now() - longFrom) / 1000);
  const during = containers();
  assert(unchanged(before.agent, during.agent) && unchanged(before.backend, during.backend), 'a container exited');

  phase = 'resume';
  volume.resume();
  const resumed = now();
  await until(90_000, 'stall cleared', () => (agentHealth(health()) === 'ok' ? true : undefined));
  results.secondsToCleared = Math.round((now() - resumed) / 1000);
  const events = stallEvents(f.logs(f.compose('ps', '-q', 'agent')));
  results.stallEvents = events;
  assert(events.stalled.length > 0 && events.cleared.length >= events.stalled.length, 'stall log events');

  phase = 'recovery';
  const stopped = await until(300_000, 'active run ended', async () => {
    const current = await runState(client.api, running);
    return ['finished', 'cancelled', 'errored'].includes(current.state) ? current : undefined;
  });
  results.activeRun = { state: stopped.state, reason: stopped.reason };
  assert(stoppedIncomplete(stopped), `the active run ended ${stopped.state} (${String(stopped.reason)})`);
  results.offeredRun = await offeredPassed(client.api, offered, 180_000, (facts) => {
    results.offeredQueue = facts;
  });
  const after = containers();
  assert(unchanged(before.agent, after.agent) && unchanged(before.backend, after.backend), 'a container exited');
  results.containers = { exited: false, restarts: after.agent.restartCount + after.backend.restartCount };
  status = 'passed';
} catch (error) {
  process.exitCode = 1;
  if (volume.suspended) volume.resume();
  await writeFailureEvidence(f, { script: 'agent-stall', phase, ...failureText(error) });
  await writeFile(
    join(evidence, 'failure-private.txt'),
    String(error instanceof Error ? error.stack : error).slice(0, 16384),
    { flag: 'wx', mode: 0o600 },
  );
} finally {
  try {
    if (volume.suspended) volume.resume();
    const captured = await captureContainers(f);
    if (status !== 'passed')
      for (const id of f.ids())
        for (const line of f.logs(id).trimEnd().split('\n').slice(-60)) process.stderr.write(line.slice(0, 400) + '\n');
    // The host's mount first, then the holder: once Docker unmounts the volume, the device is free.
    await volume.unmount();
    if (holder) f.docker.run(['rm', '--force', holder]);
    await cleanup(f, installation, captured);
    await volume.remove();
    cleanupVerified = true;
  } catch (error) {
    results.cleanupFailure = error instanceof Error ? error.message.slice(0, 1024) : 'Unknown cleanup failure';
    status = 'failed';
    process.exitCode = 1;
  }
  const outcome = {
    status,
    phase,
    cleanupVerified,
    sourceRevision: bundle.revision,
    architecture: bundle.architecture,
    harnessNode: process.version,
    results,
  };
  await writeFile(join(evidence, 'agent-stall-public.json'), JSON.stringify(outcome, null, 2), {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(JSON.stringify(outcome));
}
