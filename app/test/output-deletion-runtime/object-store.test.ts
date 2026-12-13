import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeS3 } from '../object-store/fake-s3.js';
import { bytes, id, published, s3Fixture } from '../object-store/fixture.js';
import type { S3Fixture } from '../object-store/fixture.js';
import type { OutputFileRecord } from '../../src/ports/output-bytes.js';
import type { OutputDeletionFile, OutputDeletionSummary } from '../../src/ports/output-deletion-metadata.js';
import type { OutputDeletionRuntimeOptions } from '../../src/application/output-deletion-runtime/index.js';
import { startOutputDeletionRuntime } from '../../src/application/output-deletion-runtime/index.js';

let fake: FakeS3; let files: S3Fixture | undefined;
beforeEach(async () => { fake = await new FakeS3().start(); });
afterEach(async () => { await files?.dispose(); files = undefined; await fake.stop(); });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean, ms = 5000): Promise<void> {
  const end = performance.now() + ms;
  while (!condition()) { if (performance.now() > end) throw new Error('Condition not reached'); await wait(10); }
}

/** One deletion intent over one object published to the fake store; metadata is an in-memory row. */
function deletion(store: S3Fixture['store'], record: OutputFileRecord, stallMs = 30_000) {
  const scope = { kind: 'workspace' as const, organizationId: id(1), workspaceId: id(2) };
  const summary: OutputDeletionSummary = { id: id(10), scope, requestId: id(11), runId: id(3), runVersion: 2, deletionVersion: 1, version: 1, kind: 'source', stage: 'pending', fileCount: 1, preparedCount: 0, absentCount: 0, retainedPayloadBytes: 100, metadataBytes: 65536, requestedAt: '2026-01-01T00:00:00Z' };
  let file: OutputDeletionFile = { deletionId: summary.id, deletionVersion: 1, record, version: 1, phase: 'pending_preparation', namespaceIdentity: null, preparationIdentity: null };
  const metadata = {
    reserveControl: vi.fn(async () => structuredClone(summary)),
    scan: vi.fn<NonNullable<OutputDeletionRuntimeOptions['metadata']>['scan']>(async () => ({ items: file.phase === 'absent' ? [] : [summary], nextCursor: null })),
    getFile: vi.fn(async () => structuredClone(file)),
    recordPlan: vi.fn(async (input: { plan: { namespaceIdentity: string; preparationIdentity: string } }) => {
      file = { ...file, version: 2, phase: 'prepared', namespaceIdentity: input.plan.namespaceIdentity, preparationIdentity: input.plan.preparationIdentity };
      return structuredClone(file);
    }),
    recordAbsence: vi.fn(async () => { file = { ...file, version: 3, phase: 'absent' }; return structuredClone(file); }),
  };
  const onFailure = vi.fn(async () => {});
  const runtime = startOutputDeletionRuntime({ fileOnly: true, metadata, files: store, freeSpaceReserveBytes: 0, intervalMs: 25, stallMs, onFailure } as OutputDeletionRuntimeOptions);
  return { runtime, metadata, onFailure, phase: () => file.phase };
}

it('keeps the intent pending while DELETE fails, never records absence without HEAD 404, and finishes once the store answers', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(100));
  fake.fault = (request) => (request.method === 'DELETE' ? { status: 503, code: 'SlowDown' } : undefined);
  const d = deletion(files.store, value);
  try {
    await until(() => fake.count('DELETE') >= 3);
    await wait(200);
    expect(d.phase()).toBe('prepared'); expect(d.metadata.recordAbsence).not.toHaveBeenCalled();
    expect(d.onFailure).not.toHaveBeenCalled(); expect(fake.objects.has(files.key(value))).toBe(true);
    fake.fault = () => undefined;
    await until(() => d.phase() === 'absent', 8000);
    expect(fake.objects.has(files.key(value))).toBe(false); expect(d.onFailure).not.toHaveBeenCalled();
  } finally { await d.runtime.close(); }
}, 15_000);

it('keeps a DELETE that the store acknowledges but never applies pending, as HEAD still finds the object', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(100));
  fake.fault = (request) => (request.method === 'DELETE' ? { status: 204, body: '' } : undefined);
  const d = deletion(files.store, value);
  try {
    await until(() => fake.count('DELETE') >= 3);
    await wait(100);
    expect(d.phase()).toBe('prepared'); expect(d.metadata.recordAbsence).not.toHaveBeenCalled(); expect(d.onFailure).not.toHaveBeenCalled();
  } finally { await d.runtime.close(); }
});

it('treats an unreachable store during preparation as pending, not a failure', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(100));
  fake.fault = (request) => (request.method === 'HEAD' ? { status: 500 } : undefined);
  const d = deletion(files.store, value);
  try {
    await until(() => fake.count('HEAD') >= 3);
    await wait(100);
    expect(d.phase()).toBe('pending_preparation'); expect(d.metadata.recordPlan).not.toHaveBeenCalled(); expect(d.onFailure).not.toHaveBeenCalled();
  } finally { await d.runtime.close(); }
});

it('restarts a turn whose request hangs past the no-progress bound, without failing or recording anything', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(100));
  fake.fault = (request) => (request.method === 'HEAD' ? { hang: true } : undefined);
  const d = deletion(files.store, value, 300);
  try {
    await until(() => fake.log.filter((entry) => entry.method === 'HEAD' && entry.status === 0).length >= 2, 5000);
    expect(d.phase()).toBe('pending_preparation'); expect(d.onFailure).not.toHaveBeenCalled();
  } finally { await d.runtime.close(); }
});

it('cancels a hanging removal on close and leaves the intent pending', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(100));
  const d = deletion(files.store, value);
  await until(() => d.phase() === 'prepared');
  fake.fault = (request) => (request.method === 'DELETE' ? { hang: true } : undefined);
  await until(() => fake.log.some((entry) => entry.method === 'DELETE' && entry.status === 0));
  await d.runtime.close();
  expect(d.phase()).toBe('prepared'); expect(d.metadata.recordAbsence).not.toHaveBeenCalled(); expect(d.onFailure).not.toHaveBeenCalled();
  expect(fake.objects.has(files.key(value))).toBe(true);
});

it('sets a refused identity aside as before: integrity is not a transport error', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(100));
  const d = deletion(files.store, { ...value, artifact: { ...value.artifact, identity: 'f'.repeat(64) } });
  try {
    await wait(300);
    expect(d.phase()).toBe('pending_preparation'); expect(d.metadata.recordPlan).not.toHaveBeenCalled();
  } finally { await d.runtime.close().catch(() => undefined); }
});
