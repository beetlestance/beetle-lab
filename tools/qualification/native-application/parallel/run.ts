import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { candidate } from '../load/candidate.js';
import { automaticSession, readReadyPublic } from '../compose/public.js';
import { cleanup, controlBudget } from '../compose/evidence.js';
import { cleanupLiveVolumes } from '../live-volumes.js';
import { value, finished } from '../public-api.js';
import { params, settledRuntime } from '../../resources/lifecycle/observations.js';
import { terminal } from '../../resources/lifecycle/active.js';
import { target } from '../parity/target.js';
import { author, targetHosts } from './author.js';
import { parityFailure } from '../parity/failure.js';
import { joinReads } from './reads.js';
import { activePair, queuedOnly, originals, stalled, waitReason } from './observe.js';
const MIB64 = 64 * 2 ** 20;
const [bundlePath, output, context = 'default', profile = 'shared', extra] = process.argv.slice(2);
assert(
  bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra && /^v24\./.test(process.version),
);
assert(profile === 'shared' || profile === 'isolated');
const { f } = await candidate(bundlePath, context, 512);
await mkdir(output, { mode: 0o700 });
await writeFile(
  join(output, 'owner.json'),
  JSON.stringify({ root: f.root, project: f.project, revision: f.revision, owner: randomUUID() }),
  { flag: 'wx', mode: 0o600 },
);
let installation: string | undefined;
let requestCount: (() => number) | undefined;
let status = 'failed';
let phase = 'startup';
const results: Record<string, unknown> = {};
let failure: ReturnType<typeof parityFailure> | undefined;
try {
  const counts = await target(f);
  await aliasTargets(join(f.root, 'target.json'));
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
  results.controlReserve = controlBudget(f);
  // Decision 036 measures the CPU and memory share; concurrency and processes stay fixed.
  const pool = client.installation.values.pool;
  assert.equal(pool.concurrency, 2);
  assert.equal(pool.pids, 256);
  const cap = {
    cpuMillis: Math.floor(pool.cpuMillis / 2 / 250) * 250,
    memoryBytes: Math.floor(pool.memoryBytes / 2 / MIB64) * MIB64,
  };
  assert(cap.cpuMillis >= 500 && cap.memoryBytes >= 4 * MIB64, 'Host share too small for two parallel runs');
  results.pool = pool;
  results.organizationCap = cap;
  const a = await author(client.api, 'shared', cap);
  const b = await author(client.api, 'pervu', cap);
  assert.notEqual(a.scope.organizationId, b.scope.organizationId);
  const create = async (saved: typeof a, mode: 'parallel' | 'isolated') =>
    value(
      await client.api.createRun({
        params: saved.params,
        body: {
          scope: saved.scope,
          requestId: randomUUID(),
          revisionId: saved.revision.id,
          engineProfile: 'k6-local',
          budget: client.installation.values.runDefaults.budget,
          executionPolicy: { mode, preferIdle: false },
        },
      }),
    );
  const overflow = profile === 'shared' ? await author(client.api, 'arrival', cap) : undefined;
  phase = 'start-originals';
  const first = await create(a, profile === 'shared' ? 'parallel' : 'isolated');
  // No history: each run holds its organisation's whole cap, stored on the run.
  assert.equal(first.budget.cpuMillis, cap.cpuMillis);
  assert.equal(first.budget.memoryBytes, cap.memoryBytes);
  if (profile === 'isolated')
    results.isolatedActive = await activePair({ f, client, runs: [first], counts, installation });
  const second = await create(b, 'parallel');
  assert.equal(second.budget.cpuMillis, cap.cpuMillis);
  assert.equal(second.budget.memoryBytes, cap.memoryBytes);
  if (profile === 'shared') {
    results.simultaneous = await activePair({ f, client, runs: [first, second], counts, installation });
    assert(overflow);
    const queued = await create(overflow, 'parallel');
    phase = 'overflow';
    // Own organisation and target: only the shared installation share or concurrency may hold it.
    results.overflowReason = await waitReason(client, queued, null);
    results.overflow = await queuedOnly({
      f,
      client,
      queued,
      counts,
      installation,
      activeIds: originals(f, installation),
      route: 'arrival',
    });
    value(
      await client.api.cancelRun({ params: params(queued), body: { scope: overflow.scope, requestId: randomUUID() } }),
    );
    results.overflowCancelled = await terminal(client, queued, true);
  } else {
    phase = 'isolated-queue';
    results.isolatedReason = await waitReason(client, second, 'isolated');
    results.isolatedQueue = await queuedOnly({
      f,
      client,
      queued: second,
      counts,
      installation,
      activeIds: originals(f, installation),
      route: 'pervu',
    });
  }
  phase = 'settlement';
  // Decision 039's reaper may remove a released engine container within seconds; inspect it
  // as soon as its run settles, if it is still there.
  const complete = (key: string, run: typeof first) =>
    finished(client.api, run, 200).then(
      (row) => {
        results[key] = row;
        return { row, engine: settledRuntime(f, row.run, installation!) };
      },
      async (error: unknown) => {
        results[key + 'Stalled'] = await stalled(client, run);
        throw error;
      },
    );
  const settled =
    profile === 'shared'
      ? await joinReads([complete('first', first), complete('second', second)])
      : [await complete('first', first), await complete('second', second)];
  results.completed = settled.map((item) => item.row);
  const engines = settled.map((item) => item.engine);
  results.engines = engines;
  if (profile === 'isolated') {
    // Containers when both remain; otherwise the API's own times. Either way the second run
    // was already shown queued with no original while the first was active.
    const [one, two] = settled;
    const stopped = engines[0]?.state.FinishedAt ?? one!.row.run.finishedAt;
    const started = engines[1]?.state.StartedAt ?? two!.row.run.startedAt;
    assert(typeof stopped === 'string' && typeof started === 'string');
    assert(
      Number.isFinite(Date.parse(stopped)) &&
        Number.isFinite(Date.parse(started)) &&
        Date.parse(started) >= Date.parse(stopped),
    );
    results.noExecutionOverlap = true;
  }
  const observed = await counts();
  results.target = observed;
  assert.equal(observed.ready, 2);
  assert.equal(observed.unexpected, 0);
  assert.equal(observed.work.shared!.count, 40);
  assert.equal(observed.work.pervu!.count, 40);
  assert.equal(observed.work.arrival!.count, 0);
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
        profile,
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

/** Every alias names the one synthetic target, so each suite is a distinct service to admission. */
async function aliasTargets(file: string) {
  const override = JSON.parse(await readFile(file, 'utf8')) as {
    services: { 'synthetic-target': { networks: { targets: { aliases: string[] } } } };
  };
  override.services['synthetic-target'].networks.targets.aliases = Object.values(targetHosts);
  await writeFile(file, JSON.stringify(override), { mode: 0o600 });
}
