import { afterEach, beforeEach, expect, it } from 'vitest';
import { runArtifactContentPath } from '@beetle/contracts/api';
import { FakeS3 } from '../object-store/fake-s3.js';
import { bytes, published, s3Fixture } from '../object-store/fixture.js';
import type { S3Fixture } from '../object-store/fixture.js';
import { httpFixture } from '../run-artifacts/http-fixture.js';
import type { RunArtifactsReader } from '../../src/ports/run-artifacts.js';
import type { OutputByteStore, OutputFileRecord } from '../../src/ports/output-bytes.js';
import { OutputByteError } from '../../src/ports/output-bytes.js';

// Decision 044: artefact reads from an external store that does not answer get the retryable 503
// `storage_unavailable`; nothing is streamed and nothing is reported as missing.
let fake: FakeS3; let files: S3Fixture | undefined;
beforeEach(async () => { fake = await new FakeS3().start(); });
afterEach(async () => { await files?.dispose(); files = undefined; await fake.stop(); });

function reader(record: OutputFileRecord): RunArtifactsReader {
  return {
    listRunArtifacts: async () => { throw new Error('Unexpected list'); },
    getRunArtifact: async () => ({ kind: 'metrics-csv', record } as Awaited<ReturnType<RunArtifactsReader['getRunArtifact']>>),
  };
}
function path(record: OutputFileRecord): string {
  const attempt = record.binding.key.attempt;
  return runArtifactContentPath({ organizationId: attempt.organizationId, workspaceId: attempt.workspaceId, runId: record.binding.key.runId, attemptId: attempt.attemptId, artifactId: record.artifact.artifactId });
}
async function served(store: Pick<OutputByteStore, 'read'>, record: OutputFileRecord, extra: Record<string, string> = {}) {
  const http = await httpFixture(reader(record), store);
  try {
    const reply = await http.request(path(record), extra);
    return { status: reply.status, body: reply.status === 200 || reply.status === 206 ? Buffer.from(await reply.arrayBuffer()) : await reply.json() as unknown };
  } finally { await http.close(); }
}

it('streams an object from the store, whole and ranged', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const content = bytes(70_000); const value = await published(files, content);
  expect(await served(files.store, value)).toEqual({ status: 200, body: content });
  expect(await served(files.store, value, { range: 'bytes=10-19' })).toEqual({ status: 206, body: content.subarray(10, 20) });
});

it.each([
  ['5xx after retries', { status: 503, code: 'SlowDown' }],
  ['access refused', { status: 403, code: 'AccessDenied' }],
  ['a dropped connection', { drop: true }],
] as const)('answers 503 storage_unavailable when the store fails with %s', async (_name, fault) => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(500));
  fake.fault = (request) => (request.method === 'HEAD' || request.method === 'GET' ? fault : undefined);
  expect(await served(files.store, value)).toMatchObject({ status: 503, body: { code: 'storage_unavailable', retryable: true } });
});

it('answers 503 when the store is not even reachable, without a socket held open', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(500));
  await fake.stop(); fake = await new FakeS3().start();
  expect(await served(files.store, value)).toMatchObject({ status: 503, body: { code: 'storage_unavailable' } });
});

it('refuses before any request while the store is known unreachable (the output runtime guard)', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(500));
  const before = fake.log.length;
  const refused = { read: () => ({ result: Promise.reject(new OutputByteError('unavailable')), settled: Promise.resolve() }) };
  expect(await served(refused, value)).toMatchObject({ status: 503, body: { code: 'storage_unavailable' } });
  expect(fake.log.length).toBe(before);
});

it('stops the store request when the client goes away during a hanging read', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(500));
  fake.fault = (request) => (request.method === 'HEAD' ? { hang: true } : undefined);
  const http = await httpFixture(reader(value), files.store);
  try {
    const controller = new AbortController();
    const aborted = fetch(http.origin + path(value), { headers: http.headers, signal: controller.signal }).catch((error: unknown) => error);
    while (!fake.log.some((entry) => entry.method === 'HEAD' && entry.status === 0)) await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    expect(await aborted).toMatchObject({ name: 'AbortError' });
  } finally {
    const started = performance.now();
    await http.close();
    // Closing the routes waits for the aborted read; the job's own cancellation ends it quickly.
    expect(performance.now() - started).toBeLessThan(10_000);
  }
}, 20_000);
