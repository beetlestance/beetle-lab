import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { S3Client } from '../../src/adapters/outbound/object-store/client.js';
import { s3Target } from '../../src/adapters/outbound/object-store/config.js';
import { credentialChain } from '../../src/adapters/outbound/object-store/credentials.js';
import { nativeIo } from '../../src/adapters/outbound/object-store/transport.js';
import type { Attempt } from '../../src/adapters/outbound/object-store/errors.js';
import { INSTALLATION, advance, bytes, context, deletion, finish, publishing, published, readAll, s3Fixture, staged } from './fixture.js';
import type { S3Fixture } from './fixture.js';

/**
 * Against a real S3-compatible server: Versity Gateway (versitygw, posix backend) in CI; SeaweedFS
 * and MinIO also pass. moto 5.2.7 does not: it neither validates `x-amz-checksum-sha256` nor
 * reports the multipart `-N` suffix. Set BEETLE_TEST_S3_ENDPOINT (path style),
 * optionally BEETLE_TEST_S3_BUCKET, and AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY. With
 * CI_STORES=1 a missing endpoint fails the run instead of skipping it.
 */
const endpoint = process.env.BEETLE_TEST_S3_ENDPOINT;
const bucket = process.env.BEETLE_TEST_S3_BUCKET || 'beetle-test';
const credentials = { env: { AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID ?? '', AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY ?? '' }, home: undefined };
const attempt = (): Attempt => ({ signal: AbortSignal.timeout(10_000), check: () => undefined, progress: () => undefined, remainingMs: () => 10_000 });

if (process.env.CI_STORES === '1' && !endpoint) {
  it('requires BEETLE_TEST_S3_ENDPOINT when CI_STORES=1', () => {
    throw new Error('CI_STORES=1 but BEETLE_TEST_S3_ENDPOINT is not set: no S3 test server was started');
  });
}
describe.skipIf(!endpoint)('S3 adapter against an S3-compatible server', () => {
  let files: S3Fixture | undefined; let raw: S3Client; const io = nativeIo();
  beforeAll(async () => {
    raw = new S3Client(s3Target({ bucket, endpoint: endpoint!, forcePathStyle: true, installationId: INSTALLATION }), credentialChain(credentials, io, Date.now), io);
    // CreateBucket is PUT on the bucket itself; an existing bucket of ours is fine.
    await raw.send({ method: 'PUT', key: '', accept: [200, 409] }, attempt());
  }, 20_000);
  afterEach(async () => { await files?.dispose(); files = undefined; });
  const open = (seam = {}) => s3Fixture({ endpoint: endpoint!, bucket, prefix: `it-${randomUUID()}`, credentials, seam });
  const exists = (path: string) => access(path).then(() => true, () => false);

  it('publishes by single PUT, reads whole and ranged, replays and removes', async () => {
    files = await open();
    const content = bytes(300_000); const value = await published(files, content);
    expect((await readAll(files.store, value)).equals(content)).toBe(true);
    expect((await readAll(files.store, value, 123_456, 200_000)).equals(content.subarray(123_456, 200_000))).toBe(true);
    expect(await finish(files.store.prepare(value, context()))).toMatchObject({ phase: 'published', identity: value.artifact.identity });
    const plan = await finish(files.store.prepareRemoval(deletion(value), context()));
    expect(await finish(files.store.remove(plan, context()))).toMatchObject({ phase: 'absent' });
    expect(await raw.head(files.key(value).slice(bucket.length + 1), attempt())).toBeUndefined();
    expect(await finish(files.store.remove(plan, context()))).toMatchObject({ phase: 'absent' });
  }, 30_000);
  it('publishes multipart with 5 MiB parts and a composite SHA-256 checksum', async () => {
    files = await open({ partBytes: 5 * 1024 * 1024 });
    const content = bytes(5 * 1024 * 1024 + 70_000, 5); const value = publishing(await staged(files, content));
    const receipt = await finish(files.store.publish(value, { ...context(), deadline: performance.now() + 60_000 }));
    expect(await exists(files.stagedPath(value))).toBe(false);
    const head = await raw.head(files.key(value).slice(bucket.length + 1), attempt());
    expect(head?.checksum).toMatch(/-2$/);
    const done = advance(value, receipt, 'published');
    expect((await readAll(files.store, done)).equals(content)).toBe(true);
  }, 120_000);
  it('detects a replaced object and a missing object under the marker', async () => {
    files = await open();
    const value = await published(files, bytes(1000));
    const key = files.key(value).slice(bucket.length + 1);
    await raw.send({ method: 'PUT', key, body: Buffer.from('replaced'), accept: [200] }, attempt());
    await expect(readAll(files.store, value)).rejects.toMatchObject({ code: 'integrity' });
    await raw.delete(key, attempt());
    await expect(readAll(files.store, value)).rejects.toMatchObject({ code: 'integrity' });
  }, 30_000);
  it('refuses a second marker for another installation and reports io for a store with no marker', async () => {
    files = await open();
    const { writeS3InstallationMarker, readS3InstallationMarker } = await import('../../src/adapters/outbound/object-store/index.js');
    const other = { ...files.config, installationId: '00000000-0000-4000-8000-000000000091' };
    await expect(writeS3InstallationMarker(other, { timeoutMs: 5000, seam: files.seam })).rejects.toMatchObject({ code: 'integrity' });
    expect(await readS3InstallationMarker({ ...files.config, prefix: `it-${randomUUID()}` }, { timeoutMs: 5000, seam: files.seam })).toBe('absent');
  }, 30_000);
});
