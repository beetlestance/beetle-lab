import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FakeS3 } from './fake-s3.js';
import { INSTALLATION, bytes, context, deletion, environment, finish, id, readAll, record, s3Fixture } from './fixture.js';
import type { S3Fixture } from './fixture.js';
import { ArtefactConflictError, openS3ArtefactMover } from '../../src/adapters/outbound/object-store/index.js';
import type { MovedObjects, S3StoreConfig } from '../../src/adapters/outbound/object-store/index.js';
import type { OutputFileRecord } from '../../src/ports/output-bytes.js';

let fake: FakeS3; let files: S3Fixture | undefined;
beforeEach(async () => { fake = await new FakeS3().start(); });
afterEach(async () => { await files?.dispose(); files = undefined; await fake.stop(); });

const MOVE = id(40);
const operation = () => ({ signal: new AbortController().signal, deadline: performance.now() + 10_000 });
/** A record published to local disk: its identity is the local one, which S3 can never reproduce. */
function local(content: Buffer<ArrayBuffer>, token = 7): OutputFileRecord {
  const value = record(content, token);
  return { ...value, artifact: { ...value.artifact, phase: 'published', offset: content.length, identity: 'f'.repeat(64), writer: null, version: 4 } };
}
const source = (content: Buffer) => ({ bytes: content.length, read: async (position: number, length: number) => content.subarray(position, position + length) });
const config = (endpoint: string): S3StoreConfig => ({ bucket: 'beetle', endpoint, region: 'us-east-1', forcePathStyle: true, installationId: INSTALLATION });
const mover = (endpoint: string, partBytes?: number, moved?: MovedObjects) =>
  openS3ArtefactMover(config(endpoint), { seam: { environment, ...(partBytes ? { partBytes } : {}) }, ...(moved ? { moved } : {}) });
async function moveIn(content: Buffer<ArrayBuffer>, partBytes?: number, token = 7) {
  const value = local(content, token); const s3 = mover(fake.endpoint, partBytes);
  try { expect(await s3.claim(operation())).toBe('created'); return { value, placed: await s3.place(value, source(content), MOVE, operation()) }; } finally { s3.close(); }
}
const after = (placed: { lastModified: number | null }) => ({ operationId: MOVE, movedAtMs: placed.lastModified! + 1000 });

it('copies a local artefact single-part with the move metadata, then reads and removes it under the move proof', async () => {
  const content = bytes(50_000); const { value, placed } = await moveIn(content);
  expect(placed.status).toBe('copied'); expect(placed.lastModified).toEqual(expect.any(Number));
  files = await s3Fixture({ endpoint: fake.endpoint, moved: after(placed) });
  const object = fake.objects.get(files.key(value))!;
  expect(object.checksum).toBe(createHash('sha256').update(content).digest('base64'));
  expect(object.meta).toMatchObject({ 'x-amz-meta-beetle-move': MOVE, 'x-amz-meta-beetle-token': value.artifact.token, 'x-amz-meta-beetle-installation': INSTALLATION });
  expect((await readAll(files.store, value)).equals(content)).toBe(true);
  expect((await readAll(files.store, value, 10, 20)).equals(content.subarray(10, 20))).toBe(true);
  const plan = await finish(files.store.prepareRemoval(deletion(value), context()));
  expect(await finish(files.store.remove(plan, context()))).toMatchObject({ phase: 'absent' });
  expect(fake.objects.has(files.key(value))).toBe(false);
});
it('refuses a moved object without the fact, for another move, or modified after the switch', async () => {
  const content = bytes(4000); const { value, placed } = await moveIn(content);
  for (const moved of [undefined, { operationId: id(41), movedAtMs: after(placed).movedAtMs }, { operationId: MOVE, movedAtMs: placed.lastModified! - 1000 }]) {
    files = await s3Fixture({ endpoint: fake.endpoint, marker: false, ...(moved ? { moved } : {}) });
    await expect(readAll(files.store, value)).rejects.toMatchObject({ code: 'integrity' });
    await expect(finish(files.store.prepareRemoval(deletion(value), context()))).rejects.toMatchObject({ code: 'integrity' });
    await files.dispose(); files = undefined;
  }
});
it('checks a multipart moved object by one full SHA-256 read per start, then trusts its pinned ETag', async () => {
  const content = bytes(200_000, 5); const { value, placed } = await moveIn(content, 65_536);
  files = await s3Fixture({ endpoint: fake.endpoint, marker: false, moved: after(placed) });
  expect(fake.objects.get(files.key(value))!.checksum).toMatch(/-4$/);
  const gets = () => fake.count('GET', (key) => key === files!.key(value));
  expect((await readAll(files.store, value, 0, 10)).equals(content.subarray(0, 10))).toBe(true);
  const first = gets(); expect(first).toBeGreaterThan(1);
  await readAll(files.store, value, 0, 10); expect(gets()).toBe(first + 1);
  fake.objects.get(files.key(value))!.body[3]! ^= 1; await files.reopen();
  await expect(readAll(files.store, value, 0, 10)).rejects.toMatchObject({ code: 'integrity' });
});
it('keeps the same artefact, replaces an earlier move\'s copy and stops on a different object', async () => {
  const content = bytes(3000, 9); const { value } = await moveIn(content);
  const s3 = mover(fake.endpoint);
  try {
    expect(await s3.place(value, source(content), MOVE, operation())).toMatchObject({ status: 'kept' });
    const later = id(42); const key = [...fake.objects.keys()].find((name) => name.endsWith(value.artifact.token))!;
    const before = fake.objects.get(key)!.etag;
    expect(await s3.place(value, source(content), later, operation())).toMatchObject({ status: 'copied' });
    expect(fake.objects.get(key)!.meta['x-amz-meta-beetle-move']).toBe(later);
    expect(fake.objects.get(key)!.etag).toBe(before);
    expect(fake.count('PUT', (name) => name === key)).toBe(2);
    fake.objects.get(key)!.meta['x-amz-meta-beetle-sha256'] = 'a'.repeat(64);
    await expect(s3.place(value, source(content), id(43), operation())).rejects.toBeInstanceOf(ArtefactConflictError);
  } finally { s3.close(); }
});
it('claims an absent or own marker and stops on another installation\'s', async () => {
  const s3 = mover(fake.endpoint);
  try {
    expect(await s3.claim(operation())).toBe('created'); expect(await s3.claim(operation())).toBe('present');
    fake.objects.get('beetle/beetle-installation.json')!.body = Buffer.from('{"format":"beetle.installation.marker.v1","installationId":"other"}\n');
    await expect(s3.claim(operation())).rejects.toBeInstanceOf(ArtefactConflictError);
  } finally { s3.close(); }
});
it('reads a source object by its identity or by the earlier move\'s proof, and stops on a missing one', async () => {
  const content = bytes(7000, 2); const { value, placed } = await moveIn(content);
  const read = async (moved?: MovedObjects) => {
    const s3 = mover(fake.endpoint, undefined, moved); const parts: Buffer[] = [];
    try { await s3.read(value, async (chunk) => void parts.push(Buffer.from(chunk)), operation()); return Buffer.concat(parts); } finally { s3.close(); }
  };
  await expect(read()).rejects.toMatchObject({ code: 'integrity' });
  expect((await read(after(placed))).equals(content)).toBe(true);
  fake.objects.clear(); fake.objects.set('beetle/beetle-installation.json', { body: Buffer.from(`{"format":"beetle.installation.marker.v1","installationId":"${INSTALLATION}"}\n`), etag: '"m"', checksum: '', meta: {} });
  await expect(read(after(placed))).rejects.toMatchObject({ code: 'integrity' });
});
