import { readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FakeS3 } from './fake-s3.js';
import { bytes, context, deletion, finish, published, readAll, s3Fixture } from './fixture.js';
import type { S3Fixture } from './fixture.js';
import type { OutputFileRecord } from '../../src/ports/output-bytes.js';

let fake: FakeS3; let files: S3Fixture | undefined;
beforeEach(async () => { fake = await new FakeS3().start(); });
afterEach(async () => { await files?.dispose(); files = undefined; await fake.stop(); });
const cacheDir = (root: string) => join(root, 'chart-cache');
const open = () => s3Fixture({ endpoint: fake.endpoint, cache: (root) => ({ directory: cacheDir(root), floorBytes: 0 }) });
const gets = (value: OutputFileRecord) => fake.count('GET', (key) => key === files!.key(value));

it('serves a repeated whole read from the cache without touching the store, and ranged reads from the store', async () => {
  files = await open(); const content = bytes(300_000, 2); const value = await published(files, content);
  const before = fake.log.length;
  expect((await readAll(files.store, value)).equals(content)).toBe(true);
  const fetched = gets(value); expect(fetched).toBeGreaterThan(0);
  expect(await readdir(cacheDir(files.root))).toEqual([value.artifact.sha256]);
  expect((await readAll(files.store, value)).equals(content)).toBe(true);
  expect(gets(value)).toBe(fetched);
  expect(fake.log.slice(before).filter((entry) => entry.method === 'HEAD')).toHaveLength(1);
  expect((await readAll(files.store, value, 10, 20)).equals(content.subarray(10, 20))).toBe(true);
  expect(gets(value)).toBe(fetched + 1);
});
it('re-reads from the store when the cached entry is corrupt, and repairs it', async () => {
  files = await open(); const content = bytes(90_000, 5); const value = await published(files, content);
  await readAll(files.store, value); const fetched = gets(value);
  const damaged = Buffer.from(content); damaged.writeUInt8(damaged.readUInt8(0) ^ 0xff, 0);
  await writeFile(join(cacheDir(files.root), value.artifact.sha256), damaged);
  expect((await readAll(files.store, value)).equals(content)).toBe(true);
  expect(gets(value)).toBe(fetched + 1);
  expect((await readAll(files.store, value)).equals(content)).toBe(true);
  expect(gets(value)).toBe(fetched + 1);
});
it('never caches bytes the store read rejected', async () => {
  files = await open(); const content = bytes(5000, 6); const value = await published(files, content);
  const object = fake.objects.get(files.key(value))!; object.body = Buffer.from(object.body); object.body.writeUInt8(object.body.readUInt8(0) ^ 1, 0);
  await expect(readAll(files.store, value)).rejects.toMatchObject({ code: 'integrity' });
  expect(await readdir(cacheDir(files.root))).toEqual([]);
});
it('keeps concurrent identical reads bounded: one original per object, one fill per digest', async () => {
  files = await open(); const content = bytes(200_000, 8);
  const value = await published(files, content); const twin = await published(files, content, 11);
  // The store admits one original per token, so a second read of the same object is refused, not queued.
  const same = await Promise.allSettled([readAll(files.store, value), readAll(files.store, value)]);
  expect(same.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(same.find((result) => result.status === 'rejected')).toMatchObject({ reason: { code: 'busy' } });
  await files.store.close(); await rm(cacheDir(files.root), { recursive: true }); await files.reopen();
  // Two objects with the same bytes share one digest: both reads stream, only one fill lands.
  const results = await Promise.all([readAll(files.store, value), readAll(files.store, twin)]);
  expect(results.every((result) => result.equals(content))).toBe(true);
  expect(await readdir(cacheDir(files.root))).toEqual([value.artifact.sha256]);
  const fetched = fake.count('GET', (key) => key.includes('/published/'));
  await readAll(files.store, twin); await readAll(files.store, value);
  expect(fake.count('GET', (key) => key.includes('/published/'))).toBe(fetched);
});
it('drops the entry when the object is removed', async () => {
  files = await open(); const content = bytes(4000, 9); const value = await published(files, content);
  await readAll(files.store, value);
  const request = await finish(files.store.prepareRemoval(deletion(value), context()));
  await finish(files.store.remove(request, context()));
  expect(await readdir(cacheDir(files.root))).toEqual([]);
});
it('keeps verified entries across a restart', async () => {
  files = await open(); const content = bytes(4000, 3); const value = await published(files, content);
  await readAll(files.store, value); const fetched = gets(value);
  await files.reopen();
  expect((await readAll(files.store, value)).equals(content)).toBe(true); expect(gets(value)).toBe(fetched);
});
