/** Public API steps the external-s3 cases share: runs, artefact downloads, refusals and deletion. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runArtifactContentPath, validateApi } from '@beetle/contracts/api';
import type { Run, SuiteRevision } from '@beetle/contracts/api';
import { automaticSession, hash, readContent, readReadyPublic } from '../compose/public.js';
import { finished, pause, saveRevision, value } from '../public-api.js';
import { delay } from './server.js';

export type Client = Awaited<ReturnType<typeof session>>;
export type Saved = Awaited<ReturnType<typeof saveRevision>>;
export interface Artefact {
  readonly artifactId: string;
  readonly kind: string;
  readonly bytes: number;
  readonly sha256: string;
}
/** A public session with room for the polling of a whole case, and the installation's settings. */
export async function session(origin: string) {
  const client = await automaticSession(origin, undefined, 8192);
  const installation = await readReadyPublic((signal) => client.api.getInstallationSettings({ signal }));
  return { ...client, installation };
}
/** The one-request synthetic suite the Compose profiles use, against the owned target. */
export async function suite(client: Client): Promise<Saved> {
  const source = JSON.parse(
    await readFile('contracts/fixtures/api/valid/suite-revision.json', 'utf8'),
  ) as SuiteRevision;
  const config = source.config;
  config.target = 'http://target:8080';
  config.secrets = [];
  config.requests = [
    {
      id: 'get',
      name: 'Owned request',
      method: 'GET',
      path: '/work',
      query: {},
      headers: {},
      assertions: [{ id: 'required', required: true, kind: 'statusEq', value: 200 }],
    },
  ];
  config.readiness = {
    path: '/ready',
    attempts: 1,
    intervalMs: 0,
    timeoutMs: 1000,
    wallBudgetMs: 1000,
    expectedStatus: 200,
    assertions: [],
  };
  return saveRevision(client.api, { offer: { config } });
}
function runBody(client: Client, saved: Saved) {
  return {
    scope: saved.scope,
    requestId: randomUUID(),
    revisionId: saved.revision.id,
    engineProfile: 'k6-local',
    budget: client.installation.values.runDefaults.budget,
    executionPolicy: { mode: 'parallel' as const, preferIdle: false },
  };
}
export const runParams = (run: Run) => ({
  organizationId: run.scope.organizationId,
  workspaceId: run.scope.workspaceId,
  runId: run.id,
});
export async function startRun(client: Client, saved: Saved): Promise<Run> {
  return value(await client.api.createRun({ params: saved.params, body: runBody(client, saved) }));
}
/** A new run while the store does not answer: the retryable 503 `storage_unavailable`, nothing queued. */
export async function refusedRun(client: Client, saved: Saved): Promise<void> {
  const refused = await client.api.createRun({ params: saved.params, body: runBody(client, saved) });
  assert(!refused.ok, 'a run was accepted while the artefact store did not answer');
  assert.equal(refused.error.status, 503);
  assert.equal(refused.error.protocol?.code, 'storage_unavailable');
  assert.equal(refused.error.protocol?.retryable, true);
}
/** Waits for the run's terminal state within `withinMs`, then verifies it passed. */
export async function settled(client: Client, run: Run, withinMs: number): Promise<Run> {
  const deadline = performance.now() + withinMs;
  while (performance.now() < deadline) {
    const current = value(await client.api.getRun({ params: runParams(run) }));
    if (['finished', 'cancelled', 'errored'].includes(current.state)) return (await finished(client.api, run, 200)).run;
    await pause();
  }
  throw Error('Run did not settle within its bound');
}
export async function availability(client: Client, run: Run) {
  return value(
    await client.api.listRunArtifacts({
      params: { ...runParams(run), attemptId: run.activeAttemptId },
      query: { limit: 100 },
    }),
  );
}
/** The run's artefacts once all are published (`ready`) within `withinMs`; `absent` fails. */
export async function artefacts(client: Client, run: Run, withinMs = 180_000): Promise<Artefact[]> {
  const deadline = performance.now() + withinMs;
  while (performance.now() < deadline) {
    const list = await availability(client, run);
    assert.notEqual(list.availability, 'absent', 'run artefacts reported absent');
    if (list.availability === 'ready') {
      assert(list.items.length >= 1 && list.nextCursor === null);
      return list.items.map(({ artifactId, kind, bytes, sha256 }) => ({ artifactId, kind, bytes, sha256 }));
    }
    await delay(1000);
  }
  throw Error('Run artefacts were not published within their bound');
}
const contentPath = (run: Run, item: Artefact) =>
  runArtifactContentPath({ ...runParams(run), attemptId: run.activeAttemptId, artifactId: item.artifactId });
/** Downloads every artefact whole and checks its length and SHA-256; returns the bytes read. */
export async function download(client: Client, run: Run, items: readonly Artefact[]): Promise<number> {
  let total = 0;
  for (const item of items) {
    const bytes = await readContent(await contentWhenFree(client, contentPath(run, item)), item.bytes, 4096);
    assert.equal(bytes.length, item.bytes, `${item.kind} length`);
    assert.equal(hash(bytes), item.sha256, `${item.kind} SHA-256`);
    total += bytes.length;
  }
  return total;
}
/**
 * A content read refused with 503 `capacity_unavailable` (transfer slots busy, for example just
 * after a run settles) is retryable by contract; retry it for up to 30 s, as a client would.
 * Any other answer, including `storage_unavailable`, is returned unchanged.
 */
async function contentWhenFree(client: Client, path: string): Promise<Response> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const response = await client.content(path);
    if (response.status !== 503 || Date.now() > deadline) return response;
    const text = await smallBody(response);
    if (!text.includes('"capacity_unavailable"')) return new Response(text, { status: 503 });
    await delay(500);
  }
}
/** An artefact read while the store does not answer: 503 `storage_unavailable`, never "missing". */
export async function refusedRead(client: Client, run: Run, item: Artefact): Promise<void> {
  const response = await client.content(contentPath(run, item));
  assert.equal(response.status, 503, 'artefact read while the store was down');
  const text = await smallBody(response);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    assert.fail('the refusal body is not JSON');
  }
  const checked = validateApi('ApiError', parsed);
  assert(checked.ok, 'the refusal is not an ApiError');
  assert.equal(checked.value.code, 'storage_unavailable');
}
/** At most 4 KiB of a refusal's body. */
async function smallBody(response: Response): Promise<string> {
  assert(response.body);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (let reads = 0; reads < 64; reads++) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(parts).toString('utf8');
      bytes += part.value.byteLength;
      assert(bytes <= 4096, 'refusal body bound');
      parts.push(part.value);
    }
    throw Error('refusal body fragment bound');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
/**
 * Retention deletes the run (preview, apply, completion within `withinMs`): its artefacts are
 * removed from the store, and absence is recorded only after the store proves it (decision 044).
 */
export async function deleteRun(client: Client, settledRun: Run, withinMs: number): Promise<void> {
  const { organizationId, workspaceId } = settledRun.scope;
  const scope = settledRun.scope;
  const run = value(await client.api.getRun({ params: runParams(settledRun) }));
  const settings = value(await client.api.getWorkspaceSettings({ params: { organizationId, workspaceId } }));
  const preview = value(
    await client.api.previewRunDeletion({
      params: runParams(run),
      body: {
        scope,
        runId: run.id,
        expectedRunVersion: run.version,
        requestId: randomUUID(),
        settingsId: settings.id,
        expectedVersion: settings.version,
      },
    }),
  );
  assert.deepEqual(
    preview.candidates.map((candidate) => candidate.id),
    [run.id],
  );
  value(
    await client.api.applyWorkspaceRetention({
      params: { organizationId, workspaceId },
      body: {
        scope,
        requestId: randomUUID(),
        settingsId: preview.settingsId,
        expectedVersion: preview.settingsVersion,
        snapshotId: preview.snapshotId,
        snapshotVersion: preview.version,
        page: { limit: 1 },
      },
    }),
  );
  const batch = { organizationId, workspaceId, snapshotId: preview.snapshotId };
  const deadline = performance.now() + withinMs;
  while (performance.now() < deadline) {
    const status = value(await client.api.getWorkspaceRetentionStatus({ params: batch }));
    if (status.state === 'completed') return;
    await delay(500);
  }
  throw Error('Run deletion did not complete within its bound');
}
/** `storeStatus.artefacts` as the installation status reports it; null when it names no store. */
export async function storeStatus(client: Client): Promise<string | null> {
  const status = await readReadyPublic((signal) => client.api.getInstallationStatus({ signal }));
  return status.storeStatus?.artefacts ?? null;
}
export async function awaitStore(client: Client, expected: 'reachable' | 'unreachable', withinMs: number) {
  const deadline = performance.now() + withinMs;
  const started = performance.now();
  while (performance.now() < deadline) {
    if ((await storeStatus(client)) === expected) return Math.round(performance.now() - started);
    await delay(1000);
  }
  throw Error(`The installation status did not report the store ${expected} within its bound`);
}
