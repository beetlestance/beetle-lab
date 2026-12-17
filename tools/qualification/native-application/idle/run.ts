import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { candidate } from '../load/candidate.js';
import { automaticSession, readReadyPublic } from '../compose/public.js';
import { cleanup } from '../compose/evidence.js';
import { cleanupLiveVolumes } from '../live-volumes.js';
import { value, finished, saveRevision } from '../public-api.js';
import { counts } from '../../resources/lifecycle/observations.js';
import { configuration } from '../../resources/lifecycle/configuration.js';
import { parityFailure } from '../parity/failure.js';
import { startBurner, type Burner } from './burner.js';
import { busySensor, busyWait, quietAdmission } from './observe.js';
/** Fixture maximum (45 s) plus start, finalisation and busy-host margin. */
const IDLE_SETTLEMENT_DEADLINE_MS = 120_000;
const [bundlePath, output, context = 'default', extra] = process.argv.slice(2);
assert(
  bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra && /^v24\./.test(process.version),
);
const { f } = await candidate(bundlePath, context, 128);
await mkdir(output, { mode: 0o700 });
await writeFile(
  join(output, 'owner.json'),
  JSON.stringify({ root: f.root, project: f.project, revision: f.revision, owner: randomUUID() }),
  { flag: 'wx', mode: 0o600 },
);
let installation: string | undefined;
let burner: Burner | undefined;
let requestCount: (() => number) | undefined;
let status = 'failed';
let phase = 'startup';
const results: Record<string, unknown> = {};
let failure: ReturnType<typeof parityFailure> | undefined;
try {
  f.compose('up', '-d', '--no-build');
  const session = await automaticSession(f.origin, undefined, 1024);
  requestCount = session.requests;
  const client = {
    ...session,
    installation: await readReadyPublic((signal) => session.api.getInstallationSettings({ signal })),
  };
  installation = client.installation.id;
  await writeFile(
    join(output, 'installation-owner.json'),
    JSON.stringify({ project: f.project, installationId: installation }),
    { flag: 'wx', mode: 0o600 },
  );
  const saved = await saveRevision(client.api, { offer: { config: await configuration() } });
  phase = 'busy-sensor';
  burner = startBurner(f, installation);
  results.burner = { workers: burner.workers, daemonCpus: f.environment.cpus };
  results.busySensor = await busySensor(f, burner);
  phase = 'busy-wait';
  const run = value(
    await client.api.createRun({
      params: saved.params,
      body: {
        scope: saved.scope,
        requestId: randomUUID(),
        revisionId: saved.revision.id,
        engineProfile: 'k6-local',
        budget: client.installation.values.runDefaults.budget,
        executionPolicy: { mode: 'parallel', preferIdle: true },
      },
    }),
  );
  assert.equal(run.executionPolicy.preferIdle, true);
  results.busyWait = await busyWait(f, client, run, installation, burner);
  phase = 'quiet-admission';
  burner.stop();
  results.quiet = await quietAdmission(f, client, run);
  phase = 'settlement';
  // The run is handed over as soon as it is active, so settlement covers the whole
  // fixture: 40 iterations x 1000 ms (>= 40 s, maxDuration 45 s) plus engine start
  // and finalisation on a host that was just saturated. 120 s keeps that margin;
  // the 60 s default caps at 180 polls of 250 ms (about 47 s), too tight for that.
  results.completed = await finished(client.api, run, 200, IDLE_SETTLEMENT_DEADLINE_MS);
  const observed = counts(f);
  results.target = observed;
  assert.deepEqual(observed, { ready: 1, work: 40, unexpected: 0 });
  status = 'passed';
} catch (error) {
  failure = parityFailure(error);
  process.exitCode = 1;
  await writeFile(
    join(output, 'failure-private.txt'),
    String(error instanceof Error ? error.stack : error).slice(0, 16384),
    { flag: 'wx', mode: 0o600 },
  );
} finally {
  results.clientRequests = requestCount?.() ?? 0;
  let cleanupVerified = false;
  try {
    burner?.stop();
    await cleanup(f, installation);
    if (installation) cleanupLiveVolumes({ id: installation, user: '1000:1000', docker: f.docker });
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
        revision: f.revision,
        architecture: f.architecture,
        imageIds: f.imageIds,
        harnessNode: process.version,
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
