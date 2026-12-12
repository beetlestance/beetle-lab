import { createHash, randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import type { ApiClient } from '@beetle/contracts/api';
import { savedSuite, value } from './run-fixture.js';
import { settingsFixture } from '../storage/fixture.js';
import { drainFixture, persisted, session } from './upgrade-drain-fixture.js';
import type { Session } from './upgrade-drain-fixture.js';

const fixture = drainFixture();
const drain = { scope: { kind: 'installation' as const } };
const budget = () => settingsFixture().chain.installation.values.runDefaults.budget;
type Saved = Awaited<ReturnType<typeof savedSuite>>;
const runBody = (saved: Saved) => ({
  scope: saved.scope,
  requestId: randomUUID(),
  revisionId: saved.pinned.id,
  engineProfile: 'standard',
  budget: budget(),
  executionPolicy: { mode: 'parallel' as const, preferIdle: false },
});
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 250; attempt++) {
    const current = await read();
    if (done(current)) return current;
    await delay(20);
  }
  throw new Error('Synthetic drain never settled');
}
async function previews(api: ApiClient, saved: Saved, runId: string, runVersion: number) {
  const settings = value(await api.getWorkspaceSettings({ params: saved.params }));
  const expected = { settingsId: settings.id, expectedVersion: settings.version };
  const retention = await api.previewWorkspaceRetention({
    params: saved.params,
    body: { scope: saved.scope, requestId: randomUUID(), ...expected, page: { limit: 10 } },
  });
  const deletion = await api.previewRunDeletion({
    params: { ...saved.params, runId },
    body: { scope: saved.scope, requestId: randomUUID(), runId, expectedRunVersion: runVersion, ...expected },
  });
  return [retention.ok, deletion.ok];
}

it('drains without cancelling anything, while the administrator cancels, compares and previews until every count is zero', async () => {
  const opened = await fixture.open();
  const raw = await session(opened.app);
  const api = raw.api;
  const saved = await savedSuite(api);
  const runs = [value(await api.createRun({ params: saved.params, body: runBody(saved) }))];
  runs.push(value(await api.createRun({ params: saved.params, body: runBody(saved) })));
  const job = value(
    await api.createExport({
      params: { ...saved.params, revisionId: saved.pinned.id },
      body: {
        ...runBody(saved),
        budget: { ...budget(), outputBytes: 300_000 },
        options: { scriptTimeoutMs: 180_000, maximumBuildBytes: 100_000 },
      },
    }),
  );
  value(await api.startUpgradeDrain({ body: drain }));
  // Opening the drain cancels nothing: the queued work is still there and counted.
  const draining = value(await api.getUpgradeStatus({}));
  expect(draining).toMatchObject({ phase: 'draining', unfinished: { runs: 2, exports: 1, uploads: 0, removals: 0 } });
  for (const run of runs)
    expect(value(await api.getRun({ params: { ...saved.params, runId: run.id } }))).toMatchObject({
      state: 'queued',
      cancellationRequested: false,
    });
  expect(value(await api.getExport({ params: { ...saved.params, exportId: job.id } })).state).toBe('queued');
  const refused = await api.createRun({ params: saved.params, body: runBody(saved) });
  expect(refused.ok ? 0 : refused.error.protocol?.code).toBe('upgrade_pending');

  // The administrator's own cancellations are the exceptions that drain the queue.
  for (const run of runs) {
    const cancelled = value(
      await api.cancelRun({
        params: { ...saved.params, runId: run.id },
        body: { scope: saved.scope, requestId: randomUUID() },
      }),
    );
    expect(cancelled).toMatchObject({ state: 'cancelled', cancellationRequested: true });
  }
  value(
    await api.cancelExport({
      params: { ...saved.params, exportId: job.id },
      body: { scope: saved.scope, requestId: randomUUID() },
    }),
  );
  const comparison = await api.compareRuns({
    params: saved.params,
    body: { scope: saved.scope, runIds: runs.map((run) => run.id), metric: null },
  });
  expect(comparison.ok ? 'ok' : comparison.error.protocol?.code).toBe('ok');
  const cancelled = value(await api.getRun({ params: { ...saved.params, runId: runs[0]!.id } }));
  expect(await previews(api, saved, cancelled.id, cancelled.version)).toEqual([true, true]);
  const drained = await eventually(
    () => raw.upgrade(),
    (status) => Object.values(status.unfinished).every((count) => count === 0),
  );
  expect(drained).toMatchObject({ phase: 'draining', unfinished: { runs: 0, exports: 0, uploads: 0, removals: 0 } });
  // A browser session still logs out while drained (pairing under the fence: upgrade-drain-routes).
  expect((await api.logoutBrowserSession({ body: {} })).ok).toBe(true);
});

/** One synthetic dataset, uploaded through the raw chunk route the browser uses. */
function dataset(text: string) {
  const bytes = Buffer.from(text);
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}
async function createInput(raw: Session, base: string, scope: Saved['scope'], name: string, bytes: Buffer) {
  const body = { scope, requestId: randomUUID(), name, bytes: bytes.length, sha256: dataset(bytes.toString()).sha256 };
  return raw.json<{ id: string; version: number }>('POST', `${base}/inputs`, body, 201);
}

it('lets uploads and publications already admitted finish under the drain, and counts the rest instead of cutting them off', async () => {
  const opened = await fixture.open();
  const raw = await session(opened.app);
  const api = raw.api;
  const saved = await savedSuite(api);
  const base = `/api/v2/organizations/${saved.params.organizationId}/workspaces/${saved.params.workspaceId}`;
  const sealed = dataset('sealed,synthetic\n1,2\n');
  const first = await createInput(raw, base, saved.scope, 'Sealed before the drain', sealed.bytes);
  const chunk = (id: string, payload: Buffer | PassThrough) =>
    raw.send({ method: 'PUT', url: `${base}/inputs/${id}/chunks?offset=0`, payload, type: 'application/octet-stream' });
  expect((await chunk(first.id, sealed.bytes)).statusCode).toBe(200);
  const appended = await raw.json<{ version: number }>('GET', `${base}/inputs/${first.id}`, undefined, 200);
  const seal = { scope: saved.scope, requestId: randomUUID(), expectedVersion: appended.version };
  await raw.json('POST', `${base}/inputs/${first.id}/seal`, seal, 202);

  // A chunk upload whose request was admitted before the drain opened.
  const streamed = dataset('streamed,synthetic\n3,4\n');
  const second = await createInput(raw, base, saved.scope, 'Streaming across the drain', streamed.bytes);
  const body = new PassThrough();
  const inFlight = chunk(second.id, body);
  body.write(streamed.bytes.subarray(0, 8));
  // The handler has started reading the body, so the request is past the admission hook.
  await eventually(
    async () => body.readableLength + body.writableLength,
    (buffered) => buffered === 0,
  );
  value(await api.startUpgradeDrain({ body: drain }));
  body.end(streamed.bytes.subarray(8));
  const landed = await inFlight;
  expect([landed.statusCode, landed.json()]).toMatchObject([200, { offset: streamed.bytes.length, state: 'staging' }]);

  // The publication sealed before the drain completes under it; nothing was cut off.
  const published = await eventually(
    () => raw.json<{ state: string }>('GET', `${base}/inputs/${first.id}`, undefined, 200),
    (record) => record.state === 'published',
  );
  expect(published.state).toBe('published');
  // The staged upload is neither cancelled nor advanced: it stays counted.
  const staged = await raw.json<{ version: number; state: string }>(
    'GET',
    `${base}/inputs/${second.id}`,
    undefined,
    200,
  );
  expect(staged.state).toBe('staging');
  expect((await raw.upgrade()).unfinished).toEqual({ runs: 0, exports: 0, uploads: 1, removals: 0 });
  const refusedSeal = await raw.send({
    method: 'POST',
    url: `${base}/inputs/${second.id}/seal`,
    payload: JSON.stringify({ scope: saved.scope, requestId: randomUUID(), expectedVersion: staged.version }),
  });
  expect([refusedSeal.statusCode, refusedSeal.json()]).toMatchObject([
    503,
    { code: 'upgrade_pending', retryable: true },
  ]);
  expect((await chunk(second.id, Buffer.from('x'))).statusCode).toBe(503);

  // After the administrator lifts the drain the counted upload finishes as before.
  value(await api.cancelUpgradeDrain({ body: drain }));
  const resume = { scope: saved.scope, requestId: randomUUID(), expectedVersion: staged.version };
  await raw.json('POST', `${base}/inputs/${second.id}/seal`, resume, 202);
  const settled = await eventually(
    () => raw.upgrade(),
    (status) => status.unfinished.uploads === 0,
  );
  expect(settled).toMatchObject({ phase: 'open', unfinished: { runs: 0, exports: 0, uploads: 0, removals: 0 } });
});

it('lets the administrator discard an upload still staging under the drain, and refuses every other input deletion without writes', async () => {
  const opened = await fixture.open();
  const raw = await session(opened.app);
  const api = raw.api;
  const saved = await savedSuite(api);
  const base = `/api/v2/organizations/${saved.params.organizationId}/workspaces/${saved.params.workspaceId}`;
  const read = (id: string) =>
    raw.json<{ version: number; state: string }>('GET', `${base}/inputs/${id}`, undefined, 200);
  const remove = (id: string, expectedVersion: number, requestId: string = randomUUID()) =>
    raw.send({
      method: 'DELETE',
      url: `${base}/inputs/${id}`,
      payload: JSON.stringify({ scope: saved.scope, requestId, expectedVersion }),
    });
  const sealed = dataset('discard-sealed,synthetic\n1,2\n');
  const kept = await createInput(raw, base, saved.scope, 'Published before the drain', sealed.bytes);
  const put = (id: string, bytes: Buffer) =>
    raw.send({
      method: 'PUT',
      url: `${base}/inputs/${id}/chunks?offset=0`,
      payload: bytes,
      type: 'application/octet-stream',
    });
  expect((await put(kept.id, sealed.bytes)).statusCode).toBe(200);
  const seal = { scope: saved.scope, requestId: randomUUID(), expectedVersion: (await read(kept.id)).version };
  await raw.json('POST', `${base}/inputs/${kept.id}/seal`, seal, 202);
  const published = await eventually(
    () => read(kept.id),
    (record) => record.state === 'published',
  );
  const abandoned = dataset('discard-staging,synthetic\n3,4\n');
  const staging = await createInput(raw, base, saved.scope, 'Abandoned mid-upload', abandoned.bytes);
  expect((await put(staging.id, abandoned.bytes.subarray(0, 8))).statusCode).toBe(200);
  value(await api.startUpgradeDrain({ body: drain }));
  const staged = await read(staging.id);
  expect(staged.state).toBe('staging');
  expect((await raw.upgrade()).unfinished).toEqual({ runs: 0, exports: 0, uploads: 1, removals: 0 });

  // A published input is not drain work: deleting it is refused as under the fence, with nothing written.
  const before = await persisted(opened);
  const refused = await remove(kept.id, published.version);
  expect([refused.statusCode, refused.json()]).toMatchObject([503, { code: 'upgrade_pending', retryable: true }]);
  // A staging discard at a stale version is a conflict, also without a write.
  const stale = await remove(staging.id, staged.version - 1);
  expect([stale.statusCode, stale.json()]).toMatchObject([409, { code: 'conflict' }]);
  expect(await persisted(opened)).toEqual(before);
  expect((await read(kept.id)).state).toBe('published');

  // The administrator discards the abandoned upload; a retry replays its receipt.
  const requestId = randomUUID();
  const discarded = await remove(staging.id, staged.version, requestId);
  expect([discarded.statusCode, discarded.json()]).toMatchObject([
    202,
    { operation: 'delete', acceptedVersion: staged.version + 1 },
  ]);
  const replayed = await remove(staging.id, staged.version, requestId);
  expect([replayed.statusCode, replayed.json()]).toEqual([discarded.statusCode, discarded.json()]);
  const drained = await eventually(
    () => raw.upgrade(),
    (status) => status.unfinished.uploads === 0,
  );
  expect(drained).toMatchObject({ phase: 'draining', unfinished: { runs: 0, exports: 0, uploads: 0, removals: 0 } });
  // Chunks and seals stay refused under the drain.
  expect((await put(staging.id, abandoned.bytes)).statusCode).toBe(503);
});
