/** Shared execution for the CI bundle entry (run.ts) and the manual image entry (local.ts). */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Run } from '@beetle/contracts/api';
import { UnixDockerTransport } from '../../../../agent/src/backends/docker/index.js';
import type { Fixture } from '../compose/fixture.js';
import { automaticClient } from '../compose/public.js';
import { cleanup, controlBudget } from '../compose/evidence.js';
import { cleanupLiveVolumes } from '../live-volumes.js';
import { saveRevision } from '../public-api.js';
import { nativeFailure } from '../compose/failure.js';
import { stoppedCases } from './cases.js';
import { runCase } from './case.js';
import type { CaseContext, CaseRecord } from './case.js';
import { stoppedBudget, stoppedConfiguration } from './config.js';
import { deleteStopped } from './deletion.js';
import { acceptAllCustody, custodyFacts } from './custody.js';
import { awaitReaped, stoppedOriginalCount } from './native.js';
import { killMidRelease } from '../copy-release/stopped.js';
import { copyReleaseFacts } from '../copy-release/offline.js';
import { acceptSettledOnce } from '../copy-release/values.js';

interface Progress {
  phase: string;
  installation?: string;
  results: Record<string, unknown>;
}

function transport(f: Fixture, context: string) {
  const endpoint = f.docker.run(['context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}']);
  assert(endpoint.startsWith('unix://'));
  return new UnixDockerTransport(endpoint.slice(7));
}

async function owned(output: string, f: Fixture) {
  await mkdir(output, { mode: 0o700 });
  await writeFile(
    join(output, 'owner.json'),
    JSON.stringify({ root: f.root, project: f.project, revision: f.revision, owner: randomUUID() }),
    { flag: 'wx', mode: 0o600 },
  );
}

async function cases(f: Fixture, context: string, output: string, progress: Progress) {
  f.compose('up', '-d', '--no-build');
  const client = await automaticClient(f.origin);
  const installation = client.installation.id;
  progress.installation = installation;
  await writeFile(
    join(output, 'installation-owner.json'),
    JSON.stringify({ project: f.project, installationId: installation }),
    { flag: 'wx', mode: 0o600 },
  );
  progress.results.controlReserve = controlBudget(f);
  const saved = await saveRevision(client.api, { offer: { config: await stoppedConfiguration() } });
  const budget = stoppedBudget(client.installation.values.runDefaults.budget);
  const ctx: CaseContext = { f, installation, saved, budget, transport: transport(f, context) };
  const rows: CaseRecord[] = [];
  progress.results.cases = rows;
  const settled: Run[] = [];
  const reaped: unknown[] = [];
  progress.results.reaped = reaped;
  for (const c of stoppedCases) {
    progress.phase = c.id;
    const row: CaseRecord = { id: c.id };
    rows.push(row);
    settled.push(await runCase(ctx, c, row));
    if (stoppedOriginalCount(f, installation) >= 7) reaped.push(await awaitReaped(f, installation, 0));
  }
  progress.phase = 'reaper';
  reaped.push(await awaitReaped(f, installation, 0));
  progress.phase = 'deletion';
  const deletion: Record<string, unknown> = { id: 'engine-stop' };
  progress.results.deletion = deletion;
  await deleteStopped(f.origin, settled[0]!, deletion);
  progress.phase = 'copy-release';
  const released: Record<string, unknown> = { id: 'kill-mid-release' };
  progress.results.copyRelease = released;
  const attempt = await killMidRelease(ctx, released);
  progress.phase = 'custody';
  f.compose('stop', 'frontend', 'backend', 'agent');
  const custody = custodyFacts(f, installation, rows);
  progress.results.custody = custody;
  acceptAllCustody(custody, rows);
  const [after] = copyReleaseFacts(f, installation, [attempt]);
  released.afterDeletion = after;
  acceptSettledOnce(after!);
}

export async function executeStopped(f: Fixture, context: string, output: string, identity: object) {
  await owned(output, f);
  const progress: Progress = { phase: 'startup', results: {} };
  const started = performance.now();
  let status = 'failed';
  try {
    await cases(f, context, output, progress);
    status = 'passed';
  } catch (error) {
    process.exitCode = 1;
    progress.results.failure = nativeFailure(error);
    await writeFile(
      join(output, 'failure-private.txt'),
      String(error instanceof Error ? error.stack : error).slice(0, 16384),
      { flag: 'wx', mode: 0o600 },
    );
  }
  const elapsedMs = Math.ceil(performance.now() - started);
  let cleanupVerified = false;
  try {
    await cleanup(f, progress.installation);
    if (progress.installation) cleanupLiveVolumes({ id: progress.installation, user: '1000:1000', docker: f.docker });
    cleanupVerified = true;
  } catch {
    status = 'failed';
    process.exitCode = 1;
  }
  const outcome = {
    format: 'beetle-stopped-runs',
    version: 1,
    status,
    phase: progress.phase,
    cleanupVerified,
    elapsedMs,
    sourceRevision: f.revision,
    architecture: f.architecture,
    harnessNode: process.version,
    environment: f.environment,
    imageIds: f.imageIds,
    ...identity,
    results: progress.results,
  };
  await writeFile(join(output, 'outcome-private.json'), JSON.stringify(outcome, null, 2), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ status, phase: progress.phase, cleanupVerified, elapsedMs }));
}
