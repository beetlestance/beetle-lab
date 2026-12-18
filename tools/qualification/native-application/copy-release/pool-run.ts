/**
 * Decision 069, the `copy-release` release case (report only): three runs in sequence on an
 * installation whose agent output pool is one run's budget (pool-policy.ts). Each later run can
 * be admitted only once every earlier copy is released, so run 3 starts only after copies 1 and 2
 * are. Pass: the ledger shows each unreleased copy would have blocked its successor, all three runs
 * finish passed, and every copy is released (offline facts, ./CONTEXT.md).
 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ApiClient, Run } from '@beetle/contracts/api';
import { automaticSession, readReadyPublic } from '../compose/public.js';
import { cleanup, controlBudget, agentState } from '../compose/evidence.js';
import { cleanupLiveVolumes } from '../live-volumes.js';
import { finished, saveRevision, value } from '../public-api.js';
import { counts } from '../../resources/lifecycle/observations.js';
import { candidate } from '../load/candidate.js';
import { advanced } from '../soak/advanced.js';
import { AdvancedCommandError } from '../soak/provision.js';
import { queueSample, runState } from '../disk/agent-stall-queue.js';
import { parityFailure } from '../parity/failure.js';
import { settleReleases } from './settle.js';
import { readPoolLedger } from './pool-ledger.js';
import { acceptPoolCase } from './pool-values.js';
import type { QueueSample } from './values.js';
import {
  POOL_OUTPUT_BYTES,
  POOL_RUNS,
  RUN_OUTPUT_BYTES,
  RUN_REQUESTS,
  poolConfiguration,
  poolPolicy,
} from './pool-policy.js';

/** A run of about 2 s, plus a copy release that may wait out the backend lane's 30 s idle. */
const RUN_DEADLINE_MS = 180_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const terminal = ['finished', 'cancelled', 'errored'];

/** Waits for the run to settle, sampling its queue while it is still queued. */
async function settled(api: ApiClient, run: Run, queue: QueueSample[]): Promise<Run> {
  const end = performance.now() + RUN_DEADLINE_MS;
  for (;;) {
    const current = await runState(api, run);
    if (terminal.includes(current.state)) return current;
    if (current.state === 'queued' && queue.length < 1024) queue.push(await queueSample(api, run));
    assert(performance.now() < end, `run left ${current.state} at the deadline`);
    await pause(1000);
  }
}

const [bundlePath, output, context = 'default', extra] = process.argv.slice(2);
assert(bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra);
const prepared = await candidate(bundlePath, context, 128);
let f = prepared.f;
await mkdir(output, { mode: 0o700 });
const owner = randomUUID();
await writeFile(
  join(output, 'owner.json'),
  JSON.stringify({ root: f.root, project: f.project, revision: f.revision, owner }),
  { flag: 'wx', mode: 0o600 },
);
let installation: string | undefined;
let status = 'failed';
let failure: ReturnType<typeof parityFailure> | undefined;
let phase = 'advanced-provision';
const runs: { state: string; outcome: string | null }[] = [];
const queue: QueueSample[] = [];
const results: Record<string, unknown> = { runs, queue };
try {
  const installed = await advanced(
    f,
    owner,
    context,
    (stage) => {
      results.advancedStage = stage;
    },
    poolPolicy,
  );
  f = installed.f;
  installation = installed.installationId;
  await writeFile(
    join(output, 'installation-owner.json'),
    JSON.stringify({ project: f.project, installationId: installation }),
    { flag: 'wx', mode: 0o600 },
  );
  phase = 'startup';
  f.compose('up', '-d', '--no-build');
  const client = await automaticSession(f.origin, undefined, 2048);
  const settings = await readReadyPublic((signal) => client.api.getInstallationSettings({ signal }));
  assert.equal(settings.id, installation);
  assert.equal(agentState(f).installationId, installation);
  assert.equal(settings.values.pool.outputBytes, POOL_OUTPUT_BYTES);
  assert.equal(settings.values.runDefaults.budget.outputBytes, RUN_OUTPUT_BYTES);
  results.controlReserve = controlBudget(f);
  const saved = await saveRevision(client.api, { offer: { config: poolConfiguration() } });
  phase = 'runs';
  results.poolCheck = 'admission';
  const attempts: string[] = [];
  for (let index = 0; index < POOL_RUNS; index++) {
    const queued = value(
      await client.api.createRun({
        params: saved.params,
        body: {
          scope: saved.scope,
          requestId: randomUUID(),
          revisionId: saved.revision.id,
          engineProfile: 'k6-local',
          budget: settings.values.runDefaults.budget,
          executionPolicy: { mode: 'parallel', preferIdle: false },
        },
      }),
    );
    attempts.push(queued.activeAttemptId);
    const ended = await settled(client.api, queued, queue);
    runs.push({ state: ended.state, outcome: ended.outcome ?? null });
    await finished(client.api, queued, 200, 30_000);
  }
  results.targetRequests = counts(f);
  assert.deepEqual(results.targetRequests, { ready: POOL_RUNS, work: POOL_RUNS * RUN_REQUESTS, unexpected: 0 });
  phase = 'copy-release';
  results.poolCheck = 'settle';
  // Stops the backend and agent and leaves them stopped; the ledger reads the same Journal.
  const released = await settleReleases(f, installation, attempts);
  results.copyRelease = released;
  results.poolCheck = 'ledger';
  const ledger = readPoolLedger(f, installation, attempts);
  results.ledger = ledger;
  results.poolCheck = 'released';
  phase = 'pool-verdict';
  acceptPoolCase({ ledger, runs, released: released.facts, expected: POOL_RUNS });
  status = 'passed';
} catch (error) {
  failure = parityFailure(error);
  if (error instanceof AdvancedCommandError) results.advancedFailure = error.diagnosis;
  process.exitCode = 1;
  await writeFile(
    join(output, 'failure-private.txt'),
    String(error instanceof Error ? error.stack : error).slice(0, 16384),
    { flag: 'wx', mode: 0o600 },
  );
} finally {
  let cleanupVerified = false;
  try {
    await cleanup(f, installation);
    if (installation) cleanupLiveVolumes({ id: installation, user: '1000:1000', docker: f.docker });
    f.docker.cleanup(owner);
    cleanupVerified = true;
  } catch {
    status = 'failed';
    process.exitCode = 1;
  }
  await writeFile(
    join(output, 'outcome-private.json'),
    JSON.stringify(
      {
        status,
        phase,
        cleanupVerified,
        sourceRevision: f.revision,
        architecture: f.architecture,
        harnessNode: process.version,
        environment: f.environment,
        imageIds: f.imageIds,
        archiveIdentities: prepared.identities,
        results,
        failure,
      },
      null,
      2,
    ),
    { flag: 'wx', mode: 0o600 },
  );
  console.log(JSON.stringify({ status, phase, cleanupVerified }));
}
