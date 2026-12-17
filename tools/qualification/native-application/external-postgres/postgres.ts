/**
 * Release profile `external-postgres` (plan P7): the qualified candidate images with their
 * metadata in a real PostgreSQL server (the image ci.yml pins), on linux amd64 only.
 *
 *   node --import tsx tools/qualification/native-application/external-postgres/postgres.ts <bundle.json> <new output>
 *
 * Cases, in order (values.ts): a fresh install on PostgreSQL with a run and downloads; the
 * database killed after a run is admitted, then reconciliation; a move to SQLite; a move back to
 * PostgreSQL; the latest published release installed bound to its own database, an upgrade rolled
 * back to it, then one activated (../external-stores/bound-upgrade.ts; BEETLE_BOUND_SOURCE_RELEASE
 * and BEETLE_BOUND_SOURCE_DIR name it, and a release before 3.0.0 fails those cases). It writes
 * `external-postgres-public.json` (closed facts only) and keeps failure text in
 * `failure-private.txt`. Report only in release.yml until it has passed there.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { captureBundle } from '../../../delivery/bundle.js';
import { readDeliveryJson } from '../../../delivery/files.js';
import { Recorder } from '../external-stores/recorder.js';
import { profileVerdict, publicOutcome } from '../external-stores/values.js';
import { boundPostgresCases } from './bound.js';
import { postgresCases } from './cases.js';
import { PostgresServer } from './database.js';
import { dropDatabaseEnvironment } from './stack.js';
import { externalPostgres } from './values.js';
import type { PostgresCase } from './values.js';

const [bundlePath, output, extra] = process.argv.slice(2);
assert(
  bundlePath && output && isAbsolute(bundlePath) && isAbsolute(output) && !extra,
  'Expected <bundle.json> <output>',
);
assert(process.platform === 'linux' && process.arch === 'x64', 'external-postgres runs on linux amd64 only');
const bundle = captureBundle(await readDeliveryJson(bundlePath));
assert.equal(bundle.architecture, 'amd64');
const roles = ['frontend', 'backend', 'agent', 'installer', 'engine', 'export'] as const;
const images = roles.map((role) => bundle.references[role]);
process.env.BEETLE_QUALIFICATION_REVISION = bundle.revision;
process.env.BEETLE_QUALIFICATION_ARCHITECTURE = 'amd64';
const dropped = dropDatabaseEnvironment();
if (dropped) console.log(JSON.stringify({ droppedEnvironment: dropped }));

await mkdir(output, { mode: 0o700 });
const record = new Recorder<PostgresCase>();
let server: PostgresServer | undefined;
let failed = false;
try {
  await postgresCases(
    images,
    async (stack) => {
      record.phase = 'server';
      server = await PostgresServer.create(stack.f.docker);
      await server.start();
      return server;
    },
    record,
  );
  assert(server, 'the PostgreSQL server never started');
  await boundPostgresCases(images, server, record);
  record.phase = 'cleanup';
} catch (error) {
  failed = true;
  record.failures.push(`profile: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  await record.cleanup(async () => server?.remove());
}
// One cleanup per installation that started, plus the server's.
const cleanupVerified = record.cleanupVerified(record.roots.length + 1);
const outcome = publicOutcome(
  {
    results: record.results,
    cleanupVerified,
    phase: record.phase,
    sourceRevision: bundle.revision,
    architecture: bundle.architecture,
  },
  externalPostgres,
);
if (failed || profileVerdict(record.results, cleanupVerified, externalPostgres.cases) !== 'passed') {
  process.exitCode = 1;
  await writeFile(join(output, 'failure-private.txt'), record.failures.join('\n\n').slice(0, 65_536), {
    flag: 'wx',
    mode: 0o600,
  });
  for (const line of record.failures) process.stderr.write(`${line.slice(0, 4096)}\n`);
  for (const root of record.roots)
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'tools/qualification/native-application/compose/failure-logs.ts', root],
      { stdio: ['ignore', 'inherit', 'inherit'], timeout: 60_000 },
    );
}
await writeFile(join(output, 'external-postgres-public.json'), JSON.stringify(outcome, null, 2), {
  flag: 'wx',
  mode: 0o600,
});
console.log(JSON.stringify(outcome));
