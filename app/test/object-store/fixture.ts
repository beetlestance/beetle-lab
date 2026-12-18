import { chmod, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OutputBinding } from '../../src/domain/output-owner/index.js';
import type { OutputByteStore, OutputFileRecord } from '../../src/ports/output-bytes.js';
import type { OutputDeletionStore } from '../../src/ports/output-deletion.js';
import { openS3OutputBytes, writeS3InstallationMarker } from '../../src/adapters/outbound/object-store/index.js';
import type { MovedObjects, ReadCacheOptions, S3Seam, S3StoreConfig } from '../../src/adapters/outbound/object-store/index.js';
import { advance, context, finish, id, record } from '../files/output-bytes/fixture.js';

export { advance, context, finish, id, record };
export const INSTALLATION = id(90);
export const environment = { env: { AWS_ACCESS_KEY_ID: 'AKIDTEST', AWS_SECRET_ACCESS_KEY: 'test-secret' }, home: undefined };
export type Store = OutputByteStore<OutputBinding> & OutputDeletionStore;

/** Local staging roots plus an S3 store bound to `endpoint`; the marker is written unless `marker: false`. */
export async function s3Fixture(input: { endpoint: string; bucket?: string; prefix?: string; marker?: boolean; seam?: S3Seam; credentials?: S3Seam['environment']; moved?: MovedObjects; cache?: (root: string) => ReadCacheOptions }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'beetle-object-store-'))); await chmod(root, 0o700);
  const staging = { stagingRoot: join(root, 'staging'), publishedRoot: join(root, 'published'), leasePath: join(root, 'namespace.sqlite'), createLease: true };
  await mkdir(staging.stagingRoot, { mode: 0o700 }); await mkdir(staging.publishedRoot, { mode: 0o700 });
  const config: S3StoreConfig = { bucket: input.bucket ?? 'beetle', endpoint: input.endpoint, region: 'us-east-1', forcePathStyle: true, installationId: INSTALLATION, ...(input.prefix ? { prefix: input.prefix } : {}) };
  const seam: S3Seam = { environment: input.credentials ?? environment, ...input.seam };
  if (input.marker !== false) await writeS3InstallationMarker(config, { timeoutMs: 5000, seam });
  const extra = { ...(input.moved ? { moved: input.moved } : {}), ...(input.cache ? { cache: input.cache(root) } : {}) };
  let store: Store = await openS3OutputBytes({ staging, store: config, ...extra }, seam);
  return { root, staging, config, seam, get store() { return store; },
    stagedPath: (value: OutputFileRecord) => join(staging.stagingRoot, value.binding.key.attempt.organizationId, value.binding.key.attempt.workspaceId, value.binding.key.runId, value.binding.key.attempt.attemptId, value.artifact.token),
    key: (value: OutputFileRecord) => `${config.bucket}/${input.prefix ? `${input.prefix}/` : ''}published/${value.binding.key.attempt.organizationId}/${value.binding.key.attempt.workspaceId}/${value.binding.key.runId}/${value.binding.key.attempt.attemptId}/${value.artifact.token}`,
    async reopen() { await store.close(); store = await openS3OutputBytes({ staging: { ...staging, createLease: false }, store: config, ...extra }, seam); return store; },
    async dispose() { await store.close(); await rm(root, { recursive: true, force: true }); },
  };
}
export type S3Fixture = Awaited<ReturnType<typeof s3Fixture>>;
/** Prepares and appends `bytes` in 64 KiB chunks; returns the transferring record at its full offset. */
export async function staged(files: S3Fixture, bytes: Buffer<ArrayBuffer>, token = 7): Promise<OutputFileRecord> {
  let value = record(bytes, token); value = advance(value, await finish(files.store.prepare(value, context())));
  for (let offset = 0; offset < bytes.length;) {
    const next = Math.min(offset + 65_536, bytes.length);
    value = advance(value, await finish(files.store.append({ record: value, offset, bytes: bytes.subarray(offset, next) }, context()))); offset = next;
  }
  return value;
}
export function publishing(value: OutputFileRecord): OutputFileRecord { return { ...value, artifact: { ...value.artifact, phase: 'publishing' } }; }
/** Stages and publishes; returns the published record. */
export async function published(files: S3Fixture, bytes: Buffer<ArrayBuffer>, token = 7): Promise<OutputFileRecord> {
  const value = publishing(await staged(files, bytes, token));
  return advance(value, await finish(files.store.publish(value, context())), 'published');
}
export async function readAll(store: Store, value: OutputFileRecord, start = 0, endExclusive = value.artifact.bytes): Promise<Buffer> {
  const parts: Buffer[] = [];
  await finish(store.read({ record: value, start, endExclusive, sink: { write: async (bytes: Uint8Array) => { parts.push(Buffer.from(bytes)); } } }, context()));
  return Buffer.concat(parts);
}
export function bytes(length: number, seed = 1): Buffer<ArrayBuffer> { const value = Buffer.alloc(length); for (let index = 0; index < length; index++) value[index] = (index * 31 + seed) & 0xff; return value; }
export const deletion = (value: OutputFileRecord) => ({ record: value, deletionId: id(70), deletionVersion: 1 });
