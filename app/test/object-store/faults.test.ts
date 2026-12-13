import { access } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FakeS3 } from './fake-s3.js';
import { bytes, context, finish, publishing, published, readAll, s3Fixture, staged } from './fixture.js';
import type { S3Fixture } from './fixture.js';

let fake: FakeS3; let files: S3Fixture | undefined;
beforeEach(async () => { fake = await new FakeS3().start(); });
afterEach(async () => { await files?.dispose(); files = undefined; await fake.stop(); });
const exists = (path: string) => access(path).then(() => true, () => false);
type FaultRule = FakeS3['fault'];
const isObject = (_files?: S3Fixture, token = 7) => (key: string) => key.includes('/published/') && key.endsWith(`${token}`.padStart(12, '0'));
/** Applies `fault` to at most `count` matching requests. */
function times(count: number, fault: FaultRule): FaultRule {
  let left = count; return (request) => { const value = left > 0 ? fault(request) : undefined; if (value) left--; return value; };
}

it('retries 5xx and throttling within three attempts, then publishes', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = publishing(await staged(files, bytes(1000)));
  fake.fault = times(2, (request) => (request.method === 'PUT' ? { status: 503, code: 'SlowDown' } : undefined));
  expect(await finish(files.store.publish(value, context()))).toMatchObject({ phase: 'published' });
  expect(fake.log.filter((entry) => entry.method === 'PUT' && isObject(files!)(entry.key)).map((entry) => entry.status)).toEqual([503, 503, 200]);
});
it('gives up after three 5xx as unavailable, keeps the staged bytes and publishes on a later attempt', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = publishing(await staged(files, bytes(1000)));
  fake.fault = (request) => (request.method === 'PUT' ? { status: 500 } : undefined);
  await expect(finish(files.store.publish(value, context()))).rejects.toMatchObject({ code: 'unavailable' });
  expect(fake.count('PUT', isObject(files))).toBe(3); expect(await exists(files.stagedPath(value))).toBe(true);
  fake.fault = () => undefined;
  expect(await finish(files.store.publish(value, context()))).toMatchObject({ phase: 'published' });
});
it('never retries an access refusal', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = publishing(await staged(files, bytes(10)));
  fake.fault = (request) => (request.method === 'PUT' ? { status: 403, code: 'AccessDenied' } : undefined);
  await expect(finish(files.store.publish(value, context()))).rejects.toMatchObject({ code: 'unavailable' });
  expect(fake.count('PUT', isObject(files))).toBe(1);
});
it('re-resolves credentials once after ExpiredToken', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = publishing(await staged(files, bytes(10)));
  fake.fault = times(1, (request) => (request.method === 'PUT' ? { status: 400, code: 'ExpiredToken' } : undefined));
  await expect(finish(files.store.publish(value, context()))).rejects.toMatchObject({ code: 'unavailable' });
  fake.fault = times(1, (request) => (request.method === 'PUT' ? { status: 403, code: 'ExpiredToken' } : undefined));
  expect(await finish(files.store.publish(value, context()))).toMatchObject({ phase: 'published' });
});
it('bounds a hung request by the job window and reports deadline', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(10));
  fake.fault = (request) => (request.method === 'HEAD' ? { hang: true } : undefined);
  const started = performance.now();
  const job = files.store.read({ record: value, start: 0, endExclusive: 10, sink: { write: async () => undefined } }, { deadline: performance.now() + 400, freeSpaceReserveBytes: 0 });
  await expect(job.result).rejects.toMatchObject({ code: 'deadline' }); await job.settled;
  expect(performance.now() - started).toBeLessThan(9000);
});
it('aborts in-flight requests when the store closes', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(10));
  fake.fault = (request) => (request.method === 'HEAD' ? { hang: true } : undefined);
  const job = files.store.read({ record: value, start: 0, endExclusive: 10, sink: { write: async () => undefined } }, context());
  await new Promise((resolve) => setTimeout(resolve, 100));
  const close = files.store.close();
  await expect(job.result).rejects.toMatchObject({ code: 'cancelled' }); await job.settled; await close;
  files = undefined;
});
it('resumes a truncated GET from the next undelivered byte', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const content = bytes(300_000); const value = await published(files, content);
  fake.fault = times(2, (request) => (request.method === 'GET' && isObject(files!)(request.key) ? { truncate: 70_000 } : undefined));
  expect((await readAll(files.store, value)).equals(content)).toBe(true);
  const ranges = fake.log.filter((entry) => entry.method === 'GET' && isObject(files!)(entry.key));
  expect(ranges).toHaveLength(3);
});
it('ends a read that keeps truncating without progress as unavailable', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(1000));
  fake.fault = (request) => (request.method === 'GET' && isObject(files!)(request.key) ? { truncate: 0 } : undefined);
  await expect(readAll(files.store, value)).rejects.toMatchObject({ code: 'unavailable' });
  expect(fake.count('GET', isObject(files))).toBe(3);
});
it('treats a complete but short ranged reply as integrity', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(1000));
  fake.fault = (request) => (request.method === 'GET' && isObject(files!)(request.key) ? { short: 10 } : undefined);
  await expect(readAll(files.store, value)).rejects.toMatchObject({ code: 'integrity' });
});
it('refuses publication when the stored checksum differs from the uploaded one', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = publishing(await staged(files, bytes(500)));
  fake.fault = (request) => (request.method === 'HEAD' && isObject(files!)(request.key) ? { corruptChecksum: true } : undefined);
  await expect(finish(files.store.publish(value, context()))).rejects.toMatchObject({ code: 'integrity' });
  expect(await exists(files.stagedPath(value))).toBe(true);
});
it('retries a BadDigest upload as transport corruption, bounded', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = publishing(await staged(files, bytes(500)));
  fake.fault = (request) => (request.method === 'PUT' && isObject(files!)(request.key) ? { status: 400, code: 'BadDigest' } : undefined);
  await expect(finish(files.store.publish(value, context()))).rejects.toMatchObject({ code: 'unavailable' });
  expect(fake.count('PUT', isObject(files))).toBe(3);
});
it('detects altered stored bytes on a whole read and a replaced object on any read', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(1000));
  const object = fake.objects.get(files.key(value))!;
  object.body = Buffer.from(object.body); object.body[3] = object.body[3]! ^ 1;
  await expect(readAll(files.store, value)).rejects.toMatchObject({ code: 'integrity' });
  object.etag = '"new"';
  await expect(readAll(files.store, value, 0, 1)).rejects.toMatchObject({ code: 'integrity' });
});
it('fails a read as integrity when the object is replaced between HEAD and GET (412)', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(1000));
  fake.fault = (request) => { if (request.method === 'GET' && isObject(files!)(request.key)) fake.objects.get(request.key)!.etag = '"swapped"'; return undefined; };
  await expect(readAll(files.store, value)).rejects.toMatchObject({ code: 'integrity' });
});
it('refuses a staged file whose bytes no longer match the record', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = publishing(await staged(files, bytes(500)));
  const changed = { ...value, artifact: { ...value.artifact, sha256: 'b'.repeat(64) } };
  await expect(finish(files.store.publish(changed, context()))).rejects.toMatchObject({ code: 'integrity' });
  expect(fake.count('PUT', isObject(files))).toBe(0);
});
it('aborts a multipart upload whose part keeps failing', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint, seam: { partBytes: 65_536 } });
  const value = publishing(await staged(files, bytes(200_000)));
  fake.fault = (request) => (request.method === 'PUT' && request.query.get('partNumber') === '2' ? { status: 500 } : undefined);
  await expect(finish(files.store.publish(value, context()))).rejects.toMatchObject({ code: 'unavailable' });
  expect(fake.uploads.size).toBe(0); expect(fake.count('DELETE')).toBe(1);
  expect(fake.objects.has(files.key(value))).toBe(false);
});
it('treats a 200 completion carrying an error body as unavailable and aborts', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint, seam: { partBytes: 65_536 } });
  const value = publishing(await staged(files, bytes(100_000)));
  fake.fault = (request) => (request.method === 'POST' && request.query.has('uploadId') ? { status: 200, body: '<Error><Code>InternalError</Code></Error>' } : undefined);
  await expect(finish(files.store.publish(value, context()))).rejects.toMatchObject({ code: 'unavailable' });
  expect(fake.uploads.size).toBe(0);
});
it('requires a second DELETE when the first leaves the object, then proves absence', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(10));
  const plan = await finish(files.store.prepareRemoval({ record: value, deletionId: '00000000-0000-4000-8000-000000000070', deletionVersion: 1 }, context()));
  fake.fault = times(1, (request) => (request.method === 'DELETE' ? { status: 204, body: '' } : undefined));
  expect(await finish(files.store.remove(plan, context()))).toMatchObject({ phase: 'absent' });
  expect(fake.count('DELETE')).toBe(2);
  const other = await published(files, bytes(10), 8);
  const second = await finish(files.store.prepareRemoval({ record: other, deletionId: '00000000-0000-4000-8000-000000000071', deletionVersion: 1 }, context()));
  fake.fault = (request) => (request.method === 'DELETE' ? { status: 204, body: '' } : undefined);
  await expect(finish(files.store.remove(second, context()))).rejects.toMatchObject({ code: 'unavailable' });
  expect(fake.objects.has(files.key(other))).toBe(true);
});
