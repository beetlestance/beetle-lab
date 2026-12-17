/**
 * Release profile `external-s3` (decision 044, plan S5): the qualified candidate images against
 * a real S3-compatible server, versitygw v1.12.0, on linux amd64 only.
 *
 *   BEETLE_VERSITYGW=<binary> BEETLE_UPGRADE_FROM_COMPOSE=<floor docker-compose.yml> \
 *   BEETLE_BOUND_SOURCE_RELEASE=<X.Y.Z> BEETLE_BOUND_SOURCE_DIR=<its docker-compose.yml and compose.stores.yml> \
 *     node --import tsx tools/qualification/native-application/external-stores/s3.ts <bundle.json> <new output>
 *
 * Cases, in order (values.ts): a fresh S3 install with a run and downloads; the store killed while
 * a run publishes, then recovery; a backend start with the store down; a retention delete; an
 * upgrade from the floor release's Compose file; a move to S3 and back to local; the latest
 * published release installed bound to S3, an upgrade rolled back to it, then one activated
 * (bound-upgrade.ts). A missing versitygw binary, floor file or source release fails the profile;
 * nothing is skipped. It writes
 * `external-s3-public.json` (closed facts only) and keeps failure text in `failure-private.txt`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { captureBundle } from '../../../delivery/bundle.js';
import { readDeliveryJson } from '../../../delivery/files.js';
import { boundS3Cases } from './bound.js';
import { freshCases } from './fresh.js';
import { floorCases } from './moves.js';
import { Recorder } from './recorder.js';
import { VersityServer, versitygwBinary } from './server.js';
import { dropStoreEnvironment } from './stack.js';
import { profileVerdict, publicOutcome } from './values.js';

const [bundlePath, output, extra] = process.argv.slice(2);
assert(
  bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra,
  'Expected <bundle.json> <output>',
);
assert(process.platform === 'linux' && process.arch === 'x64', 'external-s3 runs on linux amd64 only');
const binary = await versitygwBinary(process.env.BEETLE_VERSITYGW);
const floorCompose = process.env.BEETLE_UPGRADE_FROM_COMPOSE ?? '';
assert(isAbsolute(floorCompose), 'BEETLE_UPGRADE_FROM_COMPOSE must name the floor release docker-compose.yml');
await access(floorCompose);
const bundle = captureBundle(await readDeliveryJson(bundlePath));
assert.equal(bundle.architecture, 'amd64');
const roles = ['frontend', 'backend', 'agent', 'installer', 'engine', 'export'] as const;
const images = roles.map((role) => bundle.references[role]);
// The Compose fixture binds every image to this revision (compose/fixture.ts).
process.env.BEETLE_QUALIFICATION_REVISION = bundle.revision;
process.env.BEETLE_QUALIFICATION_ARCHITECTURE = 'amd64';
const dropped = dropStoreEnvironment();
if (dropped.length) console.log(JSON.stringify({ droppedEnvironment: dropped.length }));

await mkdir(output, { mode: 0o700 });
const record = new Recorder();
const server = await VersityServer.create(binary, output);
let failed = false;
try {
  record.phase = 'server';
  await server.start();
  await server.createBucket();
  await freshCases(images, server, record);
  await floorCases(images, server, floorCompose, record);
  await boundS3Cases(images, server, record);
  record.phase = 'cleanup';
} catch (error) {
  failed = true;
  record.failures.push(`profile: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  await record.cleanup(() => server.kill());
}
// One cleanup per installation that started, plus the server's.
const cleanupVerified = record.cleanupVerified(record.roots.length + 1);
const outcome = publicOutcome({
  results: record.results,
  cleanupVerified,
  phase: record.phase,
  sourceRevision: bundle.revision,
  architecture: bundle.architecture,
});
if (failed || profileVerdict(record.results, cleanupVerified) !== 'passed') {
  process.exitCode = 1;
  await writeFile(join(output, 'failure-private.txt'), record.failures.join('\n\n').slice(0, 65_536), {
    flag: 'wx',
    mode: 0o600,
  });
  for (const line of record.failures) process.stderr.write(`${line.slice(0, 4096)}\n`);
  // The container log tails each installation's cleanup saved, as the Compose profiles print them.
  for (const root of record.roots)
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'tools/qualification/native-application/compose/failure-logs.ts', root],
      { stdio: ['ignore', 'inherit', 'inherit'], timeout: 60_000 },
    );
}
await writeFile(join(output, 'external-s3-public.json'), JSON.stringify(outcome, null, 2), { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify(outcome));
