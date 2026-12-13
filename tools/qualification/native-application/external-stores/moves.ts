/**
 * The upgrade half of external-s3. The floor release (`beetle.upgradesFrom`) predates external
 * stores, so its installation is local: install it from its own published Compose file and run;
 * upgrade to the candidate with the stores overlay in the file list (and no store settings);
 * then `setup store move artefacts --to external`, read every artefact from versitygw and run
 * there; then `--to local` and read them all from disk again (decision 049).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Run } from '@beetle/contracts/api';
import type { Fixture } from '../compose/fixture.js';
import { composeProcesses } from '../compose/process.js';
import { captureContainers, failureText, writeFailureEvidence } from '../compose/evidence.js';
import type { Recorder } from './recorder.js';
import type { VersityServer } from './server.js';
import { storeStack } from './stack.js';
import type { StoreStack, Variant } from './stack.js';
import { artefacts, download, session, settled, startRun, storeStatus, suite } from './runs.js';
import type { Artefact, Client, Saved } from './runs.js';

const PREFIX = 'moved';
interface Recorded {
  readonly run: Run;
  readonly items: readonly Artefact[];
}
interface Moved {
  readonly stack: StoreStack;
  readonly server: VersityServer;
  readonly saved: Saved;
  readonly runs: Recorded[];
}

export async function floorCases(
  images: readonly string[],
  server: VersityServer,
  floorCompose: string,
  record: Recorder,
): Promise<void> {
  const stack = await storeStack(images, server, PREFIX);
  record.root(stack.f.root);
  const floor = await floorStack(stack.f, floorCompose);
  let installation: string | undefined;
  try {
    const state = await record.run('upgrade-from-floor', () =>
      upgradeFromFloor(stack, server, floor, (id) => (installation = id)),
    );
    await record.run('move-to-s3', () => moveToS3(state));
    await record.run('move-to-local', () => moveToLocal(state));
  } catch (error) {
    // Health, the last public exchanges and runner load as they were, before any teardown.
    await writeFailureEvidence(stack.f, { script: 'external-s3', phase: record.phase, ...failureText(error) });
    throw error;
  } finally {
    await record.cleanup(async () => {
      // Both files share one project: capture before the floor file's `down` removes its containers.
      await captureContainers(stack.f);
      let floorDown: unknown;
      try {
        floor.compose('down');
      } catch (error) {
        floorDown = error;
      }
      await stack.close(installation);
      if (floorDown) throw floorDown;
    });
  }
}

type Floor = Awaited<ReturnType<typeof floorStack>>;
async function upgradeFromFloor(stack: StoreStack, server: VersityServer, floor: Floor, own: (id: string) => void) {
  floor.pull();
  floor.compose('up', '-d', '--no-build');
  const before = await session(stack.f.origin);
  own(before.installation.id);
  const saved = await suite(before);
  const first = await settled(before, await startRun(before, saved), 120_000);
  floor.compose('down');
  const prepared = stack.setup('local', 'upgrade');
  assert.equal(prepared.status, 'awaiting_activation');
  assert.equal(stack.setup('local', 'upgrade', 'activate').status, 'activated');
  stack.compose('local', 'up', '-d', '--no-build');
  const after = await session(stack.f.origin);
  assert.equal(after.installation.id, before.installation.id);
  assert.equal(await storeStatus(after), null, 'a local installation reported an external store');
  const second = await settled(after, await startRun(after, saved), 120_000);
  const runs = [
    { run: first, items: await artefacts(after, first) },
    { run: second, items: await artefacts(after, second) },
  ];
  const bytes = await readAll(after, runs);
  stack.compose('local', 'down');
  assert.equal((await server.objects(PREFIX)).length, 0, 'a local installation wrote to the bucket');
  return { state: { stack, server, saved, runs }, facts: { runs: runs.length, bytes } };
}

/** The store move to versitygw; the moved objects serve, and a new run publishes there. */
async function moveToS3(state: Moved) {
  const { stack, server, saved, runs } = state;
  const expected = runs.reduce((sum, entry) => sum + entry.items.length, 0);
  const moved = move(stack, 'external');
  assert(moved.artefacts! >= expected, 'the move copied fewer artefacts than the runs hold');
  assert(await server.marker(PREFIX), 'the move did not claim the marker');
  const objects = (await server.objects(PREFIX)).length;
  assert(objects >= moved.artefacts!, 'the moved artefacts are not objects in the bucket');
  stack.compose('s3', 'up', '-d', '--no-build');
  const client = await session(stack.f.origin);
  assert.equal(await storeStatus(client), 'reachable');
  const movedBytes = await readAll(client, runs);
  const third = await settled(client, await startRun(client, saved), 120_000);
  runs.push({ run: third, items: await artefacts(client, third) });
  await download(client, third, runs[2]!.items);
  stack.compose('s3', 'down');
  return { state, facts: { artefacts: moved.artefacts, bytes: moved.bytes, objects, movedBytes } };
}

/** Back to local disk; every artefact, the one published to S3 included, reads from the volume. */
async function moveToLocal(state: Moved) {
  const { stack, runs } = state;
  const moved = move(stack, 'local');
  assert(moved.artefacts! >= runs.reduce((sum, entry) => sum + entry.items.length, 0));
  // After the switch the operator removes BEETLE_S3_*; the local variant passes none.
  stack.compose('local', 'up', '-d', '--no-build');
  const client = await session(stack.f.origin);
  assert.equal(await storeStatus(client), null, 'the installation still names an external store');
  const bytes = await readAll(client, runs);
  return { state, facts: { artefacts: moved.artefacts, bytes } };
}

function move(stack: StoreStack, to: 'external' | 'local') {
  const operationId = randomUUID();
  // `--to local` still needs the recorded settings: the source is the bound store.
  const variant: Variant = 's3';
  const moved = stack.setup(variant, 'store', 'move', 'artefacts', '--to', to, '--operation-id', operationId);
  assert.equal(moved.status, 'moved');
  assert.equal(moved.to, to);
  assert.equal(moved.operationId, operationId);
  assert(Number.isSafeInteger(moved.artefacts) && Number.isSafeInteger(moved.bytes));
  return moved;
}
async function readAll(client: Client, runs: readonly Recorded[]): Promise<number> {
  let bytes = 0;
  for (const entry of runs) bytes += await download(client, entry.run, entry.items);
  return bytes;
}

/** The same project, home and port as the candidate, served by the floor release's own file. */
async function floorStack(f: Fixture, file: string) {
  const envFile = join(f.root, 'floor.env');
  const variables = { BEETLE_HOME: f.home, BEETLE_INSTANCE: f.instance, BEETLE_PORT: new URL(f.origin).port };
  await writeFile(
    envFile,
    Object.entries({ ...variables, COMPOSE_PARALLEL_LIMIT: '1' })
      .map(([key, entry]) => `${key}='${entry}'`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
  const args = ['compose', '--project-name', f.project, '--env-file', envFile, '--file', file];
  const { compose } = composeProcesses(f.context, [...args, '--file', join(f.root, 'target.json')], f.root);
  // Pulling six images exceeds the 60 s Compose step limit; give it its own bound.
  const pull = () => {
    const environment: NodeJS.ProcessEnv = { ...process.env, DOCKER_API_VERSION: '1.47' };
    delete environment.DOCKER_HOST;
    delete environment.DOCKER_CONTEXT;
    execFileSync('docker', ['--context', f.context, ...args, 'pull', '--quiet'], {
      env: environment,
      timeout: 600_000,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  };
  return { compose, pull };
}
