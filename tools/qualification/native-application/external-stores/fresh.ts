/**
 * The fresh-install half of external-s3, on one installation bound to versitygw from setup on:
 * a run with downloads, the store killed while a run publishes, a backend start with the store
 * down, and a retention delete that removes the run's objects.
 */
import assert from 'node:assert/strict';
import type { Run } from '@beetle/contracts/api';
import { failureText, writeFailureEvidence } from '../compose/evidence.js';
import type { Recorder } from './recorder.js';
import { delay } from './server.js';
import type { VersityServer } from './server.js';
import { storeStack } from './stack.js';
import type { StoreStack } from './stack.js';
import {
  artefacts,
  awaitStore,
  deleteRun,
  download,
  refusedRead,
  refusedRun,
  runParams,
  session,
  settled,
  startRun,
  storeStatus,
  suite,
} from './runs.js';
import type { Artefact, Client, Saved } from './runs.js';

const PREFIX = 'fresh';
/** The probe runs every 30 s, every 5 s while unreachable; job outcomes count at once. */
const DETECT_MS = 60_000;
interface Fresh {
  readonly stack: StoreStack;
  readonly server: VersityServer;
  client: Client;
  readonly saved: Saved;
  readonly first: { readonly run: Run; readonly items: readonly Artefact[] };
}

export async function freshCases(images: readonly string[], server: VersityServer, record: Recorder): Promise<void> {
  const stack = await storeStack(images, server, PREFIX);
  record.root(stack.f.root);
  let installation: string | undefined;
  try {
    const state = await record.run('fresh-install', () => freshInstall(stack, server, (id) => (installation = id)));
    await record.run('publication-outage', () => publicationOutage(state));
    await record.run('start-store-down', () => startStoreDown(state));
    await record.run('retention-delete', () => retentionDelete(state));
  } catch (error) {
    // Health, the last public exchanges and runner load as they were, before any teardown.
    await writeFailureEvidence(stack.f, { script: 'external-s3', phase: record.phase, ...failureText(error) });
    throw error;
  } finally {
    await record.cleanup(() => stack.close(installation));
  }
}

async function freshInstall(stack: StoreStack, server: VersityServer, own: (installation: string) => void) {
  stack.compose('s3', 'up', '-d', '--no-build');
  assert(await server.marker(PREFIX), 'setup did not write the marker object first');
  const client = await session(stack.f.origin);
  own(client.installation.id);
  assert.equal(await storeStatus(client), 'reachable');
  const saved = await suite(client);
  const run = await settled(client, await startRun(client, saved), 120_000);
  const items = await artefacts(client, run);
  const bytes = await download(client, run, items);
  const objects = await server.objects(PREFIX);
  assert(objects.length >= items.length, 'the run artefacts are not objects in the bucket');
  const state: Fresh = { stack, server, client, saved, first: { run, items } };
  return { state, facts: { artefacts: items.length, bytes, objects: objects.length } };
}

/** SIGKILL right after a run is admitted, so its whole publication meets the outage; then recovery. */
async function publicationOutage(state: Fresh) {
  const { stack, server, client, saved } = state;
  const before = stack.backend();
  const objectsBefore = (await server.objects(PREFIX)).length;
  const run = await startRun(client, saved);
  await server.kill();
  const detectedMs = await awaitStore(client, 'unreachable', DETECT_MS);
  const pending = await pendingArtefacts(client, run);
  const health = stack.backendHealth();
  assert.deepEqual(health, { status: 503, stall: 'object_store_unreachable' });
  await refusedRun(client, saved);
  await server.start();
  const clearedMs = await awaitStore(client, 'reachable', DETECT_MS);
  const done = await settled(client, run, 180_000);
  const items = await artefacts(client, done, 180_000);
  const bytes = await download(client, done, items);
  const objects = (await server.objects(PREFIX)).length;
  assert(objects >= objectsBefore + items.length, 'the delayed publication left objects out');
  const after = stack.backend();
  assert.deepEqual(after, before, 'the backend restarted or was replaced during the outage');
  return { state, facts: { detectedMs, clearedMs, pending, artefacts: items.length, bytes, stall: health.stall } };
}
/**
 * What the artefact list says while the store is down: never `ready`, since nothing could be
 * published. A refused read is reported by its code; it is not what this case qualifies.
 */
async function pendingArtefacts(client: Client, run: Run): Promise<string> {
  const listed = await client.api.listRunArtifacts({
    params: { ...runParams(run), attemptId: run.activeAttemptId },
    query: { limit: 100 },
  });
  if (!listed.ok) return `refused_${listed.error.status ?? 0}`;
  assert.notEqual(listed.value.availability, 'ready', 'artefacts were published while the store was down');
  return listed.value.availability;
}

/** The backend starts while the store is down: it serves, refuses new work and reads, and recovers. */
async function startStoreDown(state: Fresh) {
  const { stack, server, saved, first } = state;
  stack.compose('s3', 'stop', 'backend');
  await server.kill();
  // Only the backend: the frontend already runs, and a fresh `up` would wait for a healthy backend.
  stack.compose('s3', 'up', '-d', '--no-deps', '--no-build', 'backend');
  const client = await session(stack.f.origin);
  const detectedMs = await awaitStore(client, 'unreachable', DETECT_MS);
  const before = stack.backend();
  const health = stack.backendHealth();
  assert.deepEqual(health, { status: 503, stall: 'object_store_unreachable' });
  await refusedRun(client, saved);
  await refusedRead(client, first.run, first.items[0]!);
  await server.start();
  const clearedMs = await awaitStore(client, 'reachable', DETECT_MS);
  assert.deepEqual(stack.backendHealth(), { status: 200, stall: null });
  assert.deepEqual(stack.backend(), before, 'the backend exited while the store was down');
  const run = await settled(client, await startRun(client, saved), 120_000);
  const bytes = await download(client, run, await artefacts(client, run));
  state.client = client;
  return { state, facts: { detectedMs, clearedMs, bytes, stall: health.stall } };
}

/** Retention deletes the first run; its objects leave the bucket, and nothing else does. */
async function retentionDelete(state: Fresh) {
  const { server, client, first } = state;
  const { organizationId, workspaceId } = first.run.scope;
  const runKeys = `${PREFIX}/published/${organizationId}/${workspaceId}/${first.run.id}/`;
  const before = await server.objects(PREFIX);
  const owned = before.filter((key) => key.startsWith(runKeys)).length;
  assert(owned >= first.items.length, 'the run objects are not where the adapter keys them');
  await deleteRun(client, first.run, 120_000);
  // File removal follows the batch: absence is recorded only after the store proves it.
  const deadline = performance.now() + 120_000;
  let left = owned;
  while (left > 0 && performance.now() < deadline) {
    await delay(1000);
    left = (await server.objects(PREFIX)).filter((key) => key.startsWith(runKeys)).length;
  }
  assert.equal(left, 0, 'the deleted run objects are still in the bucket');
  const remaining = (await server.objects(PREFIX)).length;
  assert.equal(remaining, before.length - owned, 'retention removed objects of other runs');
  return { state, facts: { removed: owned, remaining } };
}
