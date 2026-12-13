import { createHash } from 'node:crypto';
import { access } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FakeS3 } from './fake-s3.js';
import { INSTALLATION, advance, bytes, context, deletion, finish, publishing, published, readAll, s3Fixture, staged } from './fixture.js';
import type { S3Fixture } from './fixture.js';
import { openS3OutputBytes, readS3InstallationMarker, writeS3InstallationMarker } from '../../src/adapters/outbound/object-store/index.js';
import { openLocalOutputBytes } from '../../src/adapters/outbound/files/outputs/index.js';

let fake: FakeS3; let files: S3Fixture | undefined;
beforeEach(async () => { fake = await new FakeS3().start(); });
afterEach(async () => { await files?.dispose(); files = undefined; await fake.stop(); });
const exists = (path: string) => access(path).then(() => true, () => false);

it('stages locally, publishes by one checksummed PUT, removes the staged file and reads ranges', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint, prefix: 'team/beetle' });
  const content = bytes(100_000); const value = publishing(await staged(files, content));
  expect(fake.count('PUT', (key) => key.includes('/published/'))).toBe(0);
  const receipt = await finish(files.store.publish(value, context()));
  expect(receipt).toMatchObject({ token: value.artifact.token, offset: content.length, phase: 'published' });
  expect(receipt.identity).toMatch(/^[0-9a-f]{64}$/); expect(receipt.identity).not.toBe(value.artifact.identity);
  const object = fake.objects.get(files.key(value))!;
  expect(object.body.equals(content)).toBe(true);
  expect(object.checksum).toBe(createHash('sha256').update(content).digest('base64'));
  expect(object.meta).toMatchObject({ 'x-amz-meta-beetle-sha256': value.artifact.sha256, 'x-amz-meta-beetle-installation': INSTALLATION, 'x-amz-meta-beetle-staging': value.artifact.identity });
  expect(await exists(files.stagedPath(value))).toBe(false);
  const done = advance(value, receipt, 'published');
  expect((await readAll(files.store, done)).equals(content)).toBe(true);
  expect((await readAll(files.store, done, 70_000, 70_010)).equals(content.subarray(70_000, 70_010))).toBe(true);
  expect(await readAll(files.store, done, 5, 5)).toHaveLength(0);
  const gets = fake.log.filter((entry) => entry.method === 'GET' && entry.key === files!.key(value));
  expect(gets.every((entry) => entry.status === 206)).toBe(true);
});
it('publishes a multipart object with per-part SHA-256 and a composite checksum', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint, seam: { partBytes: 65_536 } });
  const content = bytes(200_000, 3); const value = await published(files, content);
  const object = fake.objects.get(files.key(value))!;
  expect(object.checksum).toMatch(/-4$/); expect(fake.count('PUT', (key) => key === files!.key(value))).toBe(4);
  expect(fake.uploads.size).toBe(0);
  expect((await readAll(files.store, value)).equals(content)).toBe(true);
});
it('replays prepare and publish idempotently once the object exists', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = publishing(await staged(files, bytes(3000)));
  const first = await finish(files.store.publish(value, context()));
  expect(await finish(files.store.publish(value, context()))).toEqual(first);
  expect(await finish(files.store.prepare(value, context()))).toEqual(first);
  const done = advance(value, first, 'published');
  expect(await finish(files.store.prepare(done, context()))).toEqual(first);
  await files.reopen();
  expect(await finish(files.store.prepare(done, context()))).toEqual(first);
});
it('returns the staging receipt for a publishing record whose object is not there yet', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = publishing(await staged(files, bytes(10)));
  const receipt = await finish(files.store.prepare(value, context()));
  expect(receipt).toMatchObject({ phase: 'transferring', offset: 10, identity: value.artifact.identity });
});
it('finishes a publication whose PUT reply was lost: the retry meets 412, HEAD and the checksum decide', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = publishing(await staged(files, bytes(4096)));
  let dropped = false;
  fake.fault = (request) => (request.method === 'PUT' && request.key.includes('/published/') && !dropped ? ((dropped = true), { drop: true }) : undefined);
  const receipt = await finish(files.store.publish(value, context()));
  expect(receipt.phase).toBe('published');
  expect(fake.log.filter((entry) => entry.method === 'PUT' && entry.key === files!.key(value)).map((entry) => entry.status)).toEqual([-1, 412]);
});
it('completes a lost multipart completion by HEAD and verifies a pre-existing multipart object by a full read', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint, seam: { partBytes: 65_536 } });
  const value = publishing(await staged(files, bytes(150_000)));
  let dropped = false;
  fake.fault = (request) => (request.method === 'POST' && request.query.has('uploadId') && !dropped ? ((dropped = true), { drop: true }) : undefined);
  const first = await finish(files.store.publish(value, context()));
  expect(fake.log.filter((entry) => entry.method === 'POST' && entry.query.includes('uploadId')).map((entry) => entry.status)).toEqual([-1, 404]);
  expect(fake.count('GET', (key) => key === files!.key(value))).toBe(0);
  // Crash before the staged file was removed: the next publish finds both and reads the object in full.
  const other = publishing(await staged(files, bytes(150_000, 9), 9)); let completed = false;
  fake.fault = (request) => {
    if (request.method === 'POST' && request.query.has('uploadId')) completed = true;
    return completed && request.method === 'HEAD' && request.key === files!.key(other) ? { status: 500 } : undefined;
  };
  await expect(finish(files.store.publish(other, context()))).rejects.toMatchObject({ code: 'unavailable' });
  expect(await exists(files.stagedPath(other))).toBe(true);
  fake.fault = () => undefined;
  const second = await finish(files.store.publish(other, context()));
  expect(fake.count('GET', (key) => key === files!.key(other))).toBe(1);
  expect(await exists(files.stagedPath(other))).toBe(false);
  expect(second.identity).not.toBe(first.identity);
});
it('removes by DELETE, proves absence by HEAD 404 and replays an absent removal', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(50));
  const plan = await finish(files.store.prepareRemoval(deletion(value), context()));
  expect(plan.namespaceIdentity).toMatch(/^[0-9a-f]{64}$/);
  const heads = fake.count('HEAD');
  expect(await finish(files.store.remove(plan, context()))).toMatchObject({ phase: 'absent' });
  expect(fake.objects.has(files.key(value))).toBe(false); expect(fake.count('DELETE')).toBe(1);
  expect(fake.count('HEAD') - heads).toBe(2);
  expect(await finish(files.store.remove(plan, context()))).toMatchObject({ phase: 'absent' });
  await expect(finish(files.store.remove({ ...plan, namespaceIdentity: 'f'.repeat(64) }, context()))).rejects.toMatchObject({ code: 'integrity' });
  await expect(finish(files.store.prepareRemoval(deletion(value), context()))).rejects.toMatchObject({ code: 'integrity' });
});
it('refuses to delete an object that is not the recorded one', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(50));
  const plan = await finish(files.store.prepareRemoval(deletion(value), context()));
  fake.objects.get(files.key(value))!.etag = '"replaced"';
  await expect(finish(files.store.remove(plan, context()))).rejects.toMatchObject({ code: 'integrity' });
  expect(fake.count('DELETE')).toBe(0);
});
it('writes the installation marker once and recognises another installation', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint, prefix: 'p' });
  expect(fake.objects.get('beetle/p/beetle-installation.json')!.body.toString()).toBe(`{"format":"beetle.installation.marker.v1","installationId":"${INSTALLATION}"}\n`);
  expect(await writeS3InstallationMarker(files.config, { timeoutMs: 5000, seam: files.seam })).toBe('present');
  expect(await readS3InstallationMarker(files.config, { timeoutMs: 5000, seam: files.seam })).toBe('present');
  const other = { ...files.config, installationId: '00000000-0000-4000-8000-000000000091' };
  expect(await readS3InstallationMarker(other, { timeoutMs: 5000, seam: files.seam })).toBe('mismatch');
  await expect(writeS3InstallationMarker(other, { timeoutMs: 5000, seam: files.seam })).rejects.toMatchObject({ code: 'integrity' });
  expect(await readS3InstallationMarker({ ...files.config, prefix: 'q' }, { timeoutMs: 5000, seam: files.seam })).toBe('absent');
});
it('publishes only under this installation marker', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint, marker: false });
  const value = publishing(await staged(files, bytes(10)));
  await expect(finish(files.store.publish(value, context()))).rejects.toMatchObject({ code: 'io' });
  fake.objects.set('beetle/beetle-installation.json', { body: Buffer.from('{"other":true}'), etag: '"x"', checksum: '', meta: {} });
  await expect(finish(files.store.publish(value, context()))).rejects.toMatchObject({ code: 'integrity' });
  expect(await exists(files.stagedPath(value))).toBe(true);
});
it('reports a missing object as integrity under the marker and as io without it', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  const value = await published(files, bytes(20));
  fake.objects.delete(files.key(value));
  await expect(readAll(files.store, value)).rejects.toMatchObject({ code: 'integrity' });
  fake.objects.delete('beetle/beetle-installation.json');
  await expect(readAll(files.store, value)).rejects.toMatchObject({ code: 'io' });
});
it('opens without the network and reports an unreachable store as unavailable', async () => {
  const endpoint = fake.endpoint; await fake.stop(); fake = await new FakeS3().start();
  files = await s3Fixture({ endpoint, marker: false });
  const value = publishing(await staged(files, bytes(10)));
  await expect(finish(files.store.publish(value, { ...context(), deadline: performance.now() + 3000 }))).rejects.toMatchObject({ code: 'unavailable' });
});
it('holds the single process namespace with the local store', async () => {
  files = await s3Fixture({ endpoint: fake.endpoint });
  await expect(openLocalOutputBytes(files.staging)).rejects.toMatchObject({ code: 'busy' });
  await expect(openS3OutputBytes({ staging: files.staging, store: files.config }, files.seam)).rejects.toMatchObject({ code: 'busy' });
});
it.each([
  [{ bucket: 'Bad_Bucket' }], [{ bucket: 'a.b' }], [{ endpoint: 'ftp://x' }], [{ endpoint: 'https://u:p@x' }], [{ endpoint: 'https://x/path' }],
  [{ prefix: '/abs' }], [{ prefix: 'a/../b' }], [{ region: 'US EAST' }], [{ installationId: 'nope' }], [{ forcePathStyle: 'yes' }], [{ extra: 1 }],
])('refuses invalid store config %j', async (change) => {
  const staging = { stagingRoot: '/nonexistent/s', publishedRoot: '/nonexistent/p', leasePath: '/nonexistent/l', createLease: false };
  const store = { bucket: 'beetle', installationId: INSTALLATION, ...change } as never;
  await expect(openS3OutputBytes({ staging, store }, { environment: { env: {}, home: undefined } })).rejects.toMatchObject({ code: 'invalid_input' });
});
