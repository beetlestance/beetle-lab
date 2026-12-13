import Fastify from 'fastify';
import { lstat, readFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { nativePort } from '../../../src/adapters/outbound/files/custody/index.js';
import { StorageStalls, watchedPort } from '../../../src/adapters/outbound/files/custody/stalls.js';
import { registerStorageHealth } from '../../../src/bootstrap/storage-health.js';
import { startOutputDeletionRuntime } from '../../../src/application/output-deletion-runtime/index.js';
import type { OutputDeletionFile, OutputDeletionSummary } from '../../../src/ports/output-deletion-metadata.js';
import type { OutputDeletionRequest } from '../../../src/ports/output-deletion.js';
import type { OutputFileRecord } from '../../../src/ports/output-bytes.js';
import { advance, context, deferred, finish, fixture, id, pending, populated, record as fileRecord } from './fixture.js';
import type { Fixture } from './fixture.js';

// Slow-storage decision 6: a stalled native file operation fails /healthz with a fixed reason
// within its owner's no-progress bound, nothing exits, and health recovers once it returns.
let files: Fixture | undefined;
const servers: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await files?.dispose();
  files = undefined;
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
async function health() {
  const server = Fastify();
  servers.push(server);
  registerStorageHealth(server, () => 'ready');
  await server.ready();
  return async () => {
    const reply = await server.inject({ url: '/healthz' });
    return { code: reply.statusCode, body: reply.json() as Record<string, unknown> };
  };
}
/** A native seam holding the first matching operation until released. */
function holding(kind: 'link' | 'unlink' | 'fstat') {
  const gate = deferred();
  const entered = deferred();
  const state = { enabled: false, held: 0 };
  const hold = async () => {
    if (!state.enabled || state.held++) return;
    entered.resolve();
    await gate.promise;
  };
  const port = {
    ...nativePort,
    link: async (source: string, destination: string) => {
      if (kind === 'link') await hold();
      await nativePort.link(source, destination);
    },
    unlink: async (path: string) => {
      if (kind === 'unlink') await hold();
      await nativePort.unlink(path);
    },
    // Only an open regular file's status: the call the monitor did not time before.
    fstat: async (handle: Parameters<typeof nativePort.fstat>[0]) => {
      const status = await nativePort.fstat(handle);
      if (kind === 'fstat' && status.isFile()) await hold();
      return status;
    },
  };
  return { port, gate, entered, state };
}
const stalled = { code: 503, body: { status: 'unavailable', storage: 'ready', stall: 'storage_stalled' } };

it('reports a stalled publication within its bound, then publishes exactly once when it returns', async () => {
  const seam = holding('link');
  files = await fixture(seam.port);
  const probe = await health();
  const value = await populated(files);
  const publishing = { ...value, artifact: { ...value.artifact, phase: 'publishing' as const } };
  seam.state.enabled = true;
  // The window is the job's no-progress bound; 1.5 s stands in for publication's 300 s.
  const job = files.store.publish(publishing, { ...context(), deadline: performance.now() + 1500 });
  await seam.entered.promise;
  expect(await probe()).toMatchObject({ code: 200, body: { status: 'ok' } });
  await vi.waitFor(async () => expect(await probe()).toMatchObject(stalled), { timeout: 5000, interval: 50 });
  expect(Object.keys((await probe()).body)).toEqual(['status', 'storage', 'storageLatency', 'stall']);
  expect(await pending(job.settled)).toBe(true);
  seam.gate.resolve();
  // The stalled link counts as progress when it returns, so the job finishes instead of expiring.
  const receipt = await finish(job);
  expect(receipt.phase).toBe('published');
  expect(await probe()).toMatchObject({ code: 200, body: { status: 'ok' } });
  expect('stall' in (await probe()).body).toBe(false);
  const published = advance(publishing, receipt, 'published');
  expect(await readFile(files.path(published, true), 'utf8')).toBe('abc');
  expect((await lstat(files.path(published, true))).nlink).toBe(1);
  await expect(lstat(files.path(published))).rejects.toMatchObject({ code: 'ENOENT' });
  // Replaying the publication finds the one published file; nothing is duplicated or lost.
  expect((await finish(files.store.publish(publishing, context()))).identity).toBe(receipt.identity);
}, 20_000);

it('reports a held stat of an open file within its bound, then clears it when the stat returns', async () => {
  const seam = holding('fstat');
  files = await fixture(seam.port);
  const probe = await health();
  const value = await populated(files);
  const publishing = { ...value, artifact: { ...value.artifact, phase: 'publishing' as const } };
  seam.state.enabled = true;
  const job = files.store.publish(publishing, { ...context(), deadline: performance.now() + 1500 });
  await seam.entered.promise;
  expect(await probe()).toMatchObject({ code: 200, body: { status: 'ok' } });
  await vi.waitFor(async () => expect(await probe()).toMatchObject(stalled), { timeout: 5000, interval: 50 });
  expect(await pending(job.settled)).toBe(true);
  seam.gate.resolve();
  const receipt = await finish(job);
  expect(receipt.phase).toBe('published');
  expect(await probe()).toMatchObject({ code: 200, body: { status: 'ok' } });
  expect('stall' in (await probe()).body).toBe(false);
  expect(await readFile(files.path(advance(publishing, receipt, 'published'), true), 'utf8')).toBe('abc');
}, 20_000);

it('keeps a slow but progressing job alive past its window: the deadline counts time without progress', async () => {
  let now = 1000;
  const slow = {
    ...nativePort,
    write: async (...args: Parameters<typeof nativePort.write>) => {
      now += 60;
      return nativePort.write(...args);
    },
    sync: async (...args: Parameters<typeof nativePort.sync>) => {
      now += 60;
      return nativePort.sync(...args);
    },
  };
  files = await fixture(slow, () => now);
  const bytes = Buffer.alloc(3 * 65_536, 1);
  let value = fileRecord(bytes);
  value = advance(value, await finish(files.store.prepare(value, { deadline: now + 5000, freeSpaceReserveBytes: 0 })));
  const started = now;
  for (let offset = 0; offset < bytes.length; offset += 65_536) {
    const ctx = { deadline: now + 100, freeSpaceReserveBytes: 0 };
    value = advance(value, await finish(files.store.append({ record: value, offset, bytes: bytes.subarray(offset, offset + 65_536) }, ctx)));
  }
  expect(now - started).toBeGreaterThan(100);
  expect(value.artifact.offset).toBe(bytes.length);
});

it('still expires a job that waits without native progress', async () => {
  let now = 100;
  files = await fixture(nativePort, () => now);
  const value = await populated(files);
  const publishing = { ...value, artifact: { ...value.artifact, phase: 'publishing' as const } };
  const published: OutputFileRecord = advance(publishing, await finish(files.store.publish(publishing, { deadline: 5000, freeSpaceReserveBytes: 0 })), 'published');
  const sink = { write: async () => { now += 500; } };
  const job = files.store.read({ record: published, start: 0, endExclusive: 3, sink }, { deadline: now + 200, freeSpaceReserveBytes: 0 });
  await expect(finish(job)).rejects.toMatchObject({ code: 'deadline' });
});

it('reports a stalled deletion without failing, then records the absence once after release', async () => {
  const seam = holding('unlink');
  files = await fixture(seam.port);
  const probe = await health();
  const value = await populated(files);
  const publishing = { ...value, artifact: { ...value.artifact, phase: 'publishing' as const } };
  const record = advance(publishing, await finish(files.store.publish(publishing, context())), 'published');
  const scope = { kind: 'workspace' as const, organizationId: id(1), workspaceId: id(2) };
  const summary: OutputDeletionSummary = { id: id(10), scope, requestId: id(11), runId: id(3), runVersion: 2, deletionVersion: 1, version: 1,
    kind: 'source', stage: 'pending', fileCount: 1, preparedCount: 0, absentCount: 0, retainedPayloadBytes: 3, metadataBytes: 65536,
    requestedAt: '2026-01-01T00:00:00Z' };
  let file: OutputDeletionFile = { deletionId: summary.id, deletionVersion: 1, record, version: 1, phase: 'pending_preparation',
    namespaceIdentity: null, preparationIdentity: null };
  const recordAbsence = vi.fn(async ({ receipt }: { receipt: OutputDeletionRequest & { phase: 'absent' } }) => {
    expect(receipt.phase).toBe('absent');
    file = { ...file, version: file.version + 1, phase: 'absent' };
    return structuredClone(file);
  });
  const metadata = {
    reserveControl: vi.fn(async () => structuredClone(summary)),
    scan: vi.fn(async () => ({ items: file.phase === 'absent' ? [] : [summary], nextCursor: null })),
    getFile: vi.fn(async () => structuredClone(file)),
    recordPlan: vi.fn(async ({ plan }: { plan: OutputDeletionRequest }) => {
      file = { ...file, version: 2, phase: 'prepared', namespaceIdentity: plan.namespaceIdentity, preparationIdentity: plan.preparationIdentity };
      return structuredClone(file);
    }),
    recordAbsence,
  };
  const onFailure = vi.fn(async () => undefined);
  seam.state.enabled = true;
  const runtime = startOutputDeletionRuntime({ fileOnly: true, metadata: metadata as never, files: files.store, freeSpaceReserveBytes: 0,
    intervalMs: 25, stallMs: 1500, onFailure });
  try {
    await seam.entered.promise;
    await vi.waitFor(async () => expect(await probe()).toMatchObject(stalled), { timeout: 5000, interval: 50 });
    // Held well past its bound: nothing fails or exits; the original is retained.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(onFailure).not.toHaveBeenCalled();
    expect(recordAbsence).not.toHaveBeenCalled();
    seam.gate.resolve();
    await vi.waitFor(() => expect(file.phase).toBe('absent'), { timeout: 5000, interval: 25 });
    expect(await probe()).toMatchObject({ code: 200 });
    expect(recordAbsence).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();
    await expect(lstat(files.path(record, true))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await runtime.close();
  }
}, 20_000);

it('logs a stall once and its clearing, and only past the bound', async () => {
  let now = 0;
  const lines: string[] = [];
  const stalls = new StorageStalls(() => now, (line) => lines.push(line));
  const gate = deferred();
  const port = watchedPort({ ...nativePort, statfs: async () => { await gate.promise; return nativePort.statfs('/', { bigint: true }); } },
    { owner: 'upload_staging', boundMs: 30_000 }, stalls);
  const issued = port.statfs('/', { bigint: true });
  now = 29_999;
  expect(stalls.stalled()).toBeNull();
  now = 30_000;
  expect(stalls.stalled()).toBe('upload_staging');
  expect(stalls.stalled()).toBe('upload_staging');
  now = 31_000;
  gate.resolve();
  await issued;
  expect(stalls.stalled()).toBeNull();
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    { component: 'backend', event: 'storage_stalled', owner: 'upload_staging', forMs: 30_000 },
    { component: 'backend', event: 'storage_stall_cleared', owner: 'upload_staging', forMs: 31_000 },
  ]);
});
