/** Report-only stack overhead: the product against bare k6 on one host. Not a gate. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { cleanup } from '../compose/evidence.js';
import { cleanupLiveVolumes } from '../live-volumes.js';
import { counts } from '../../resources/lifecycle/observations.js';
import { candidate } from '../load/candidate.js';
import { bareLabel } from './bare.js';
import { dockerCommand } from './engine.js';
import { measure } from './measure.js';
import { open, withTarget, workload } from './session.js';
import { writeTarget } from './target.js';
const [bundlePath, output, context = 'default', extra] = process.argv.slice(2);
assert(bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra);
const { f: base } = await candidate(bundlePath, context);
await mkdir(output, { mode: 0o700 });
await writeFile(
  join(output, 'owner.json'),
  JSON.stringify({ root: base.root, project: base.project, revision: base.revision, owner: randomUUID() }),
  { flag: 'wx', mode: 0o600 },
);
let f = base;
let installation: string | undefined;
let status = 'failed';
let phase = 'startup';
const results: Record<string, unknown> = {};

/** Bare containers carry no Compose or installation label, so they go before Compose teardown. */
async function removeBareContainers() {
  const label = `${bareLabel}=${f.project}`;
  const listed = await dockerCommand({
    context,
    args: ['ps', '-aq', '--no-trunc', '--filter', `label=${label}`],
    timeoutMs: 20000,
  });
  assert.equal(listed.code, 0);
  const ids = listed.output.split('\n').filter((id) => /^[a-f0-9]{64}$/.test(id));
  assert(ids.length <= 16);
  if (ids.length)
    assert.equal((await dockerCommand({ context, args: ['rm', '-f', ...ids], timeoutMs: 30000 })).code, 0);
}

try {
  results.targetSourceSha256 = await writeTarget(join(output, 'target.json'));
  f = withTarget(base, join(output, 'target.json'));
  f.compose('up', '-d', '--no-build');
  const opened = await open(f);
  installation = opened.installation.id;
  await writeFile(
    join(output, 'installation-owner.json'),
    JSON.stringify({ project: f.project, installationId: installation }),
    { flag: 'wx', mode: 0o600 },
  );
  phase = 'export';
  const prepared = await workload(opened);
  results.scriptSha256 = prepared.scriptSha256;
  phase = 'trials';
  const measured = await measure(
    {
      context,
      transport: opened.transport,
      project: f.project,
      network: `${f.project}-targets`,
      engineImage: f.imageIds.engine!,
      controls: opened.controls,
      counts: () => counts(f),
      api: opened.client.api,
      installationId: installation,
      saved: prepared.saved,
      budget: opened.installation.values.runDefaults.budget,
    },
    prepared.script,
    (trials) => {
      results.trials = trials;
    },
  );
  results.limits = measured.limits;
  results.overhead = measured.overhead;
  status = 'measured';
} catch (error) {
  results.failure = (error instanceof Error ? error.message : String(error)).slice(0, 512);
  process.exitCode = 1;
  await writeFile(
    join(output, 'failure-private.txt'),
    String(error instanceof Error ? error.stack : error).slice(0, 16384),
    { flag: 'wx', mode: 0o600 },
  );
} finally {
  let cleanupVerified = false;
  try {
    await removeBareContainers();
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
        sourceRevision: f.revision,
        architecture: f.architecture,
        harnessNode: process.version,
        environment: f.environment,
        imageIds: f.imageIds,
        results,
      },
      null,
      2,
    ),
    { flag: 'wx', mode: 0o600 },
  );
  console.log(JSON.stringify({ status, phase, cleanupVerified }));
}
