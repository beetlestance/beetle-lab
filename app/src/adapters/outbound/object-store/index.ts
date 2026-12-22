import { isAbsolute, normalize } from 'node:path';
import type { OutputBinding } from '../../../domain/output-owner/index.js';
import { OutputByteError } from '../../../ports/output-bytes.js';
import type { OutputByteStore } from '../../../ports/output-bytes.js';
import type { OutputDeletionStore } from '../../../ports/output-deletion.js';
import { fields, ownProcess } from '../files/outputs/index.js';
import type { StagingOptions } from '../files/outputs/index.js';
import type { S3StoreConfig } from './config.js';
import type { S3Client } from './client.js';
import { connect } from './connection.js';
import type { S3Seam } from './connection.js';
import { PART_BYTES } from './publish.js';
import { S3OutputStore } from './store.js';
import { byteError } from './errors.js';
import type { Attempt } from './errors.js';
import { readMarker, writeMarker } from './marker.js';
import type { MarkerState } from './marker.js';
import { ObjectProof } from './moved.js';
import { ReadCache } from './read-cache.js';
import type { ReadCacheOptions } from './read-cache.js';
import type { MovedObjects } from './moved.js';

export type { S3StoreConfig } from './config.js';
export type { CredentialEnvironment } from './credentials.js';
export type { MarkerState } from './marker.js';
export type { MovedObjects } from './moved.js';
export type { ReadCacheOptions } from './read-cache.js';
export { READ_CACHE_BYTES, READ_CACHE_ENTRY_BYTES } from './read-cache.js';
export type { S3Seam } from './connection.js';
export { openS3ArtefactMover, ArtefactConflictError } from './mover.js';
export type { S3ArtefactMover, PlacedObject, MoveOperation } from './mover.js';
export { MARKER_FORMAT } from './marker.js';
export { openS3InputBytes } from './inputs.js';
export type { S3InputBytes } from './inputs.js';

export interface S3OutputOptions {
  /** The local staging half: the same roots and lease as the local store. */
  readonly staging: StagingOptions;
  readonly store: S3StoreConfig;
  /** The settled store move into this bucket, whose copies keep their local identity (decision 049). */
  readonly moved?: MovedObjects;
  /** Decision 068: the disposable disk cache for whole published reads; absent, every read goes to S3. */
  readonly cache?: ReadCacheOptions;
}
/**
 * An `OutputByteStore` and `OutputDeletionStore` that stage locally and publish to S3.
 * Opening makes no network call: an unreachable store shows up in the jobs as `io`.
 * It holds the process's single output namespace, like `openLocalOutputBytes`.
 */
export async function openS3OutputBytes(
  options: S3OutputOptions,
  seam?: S3Seam,
): Promise<OutputByteStore<OutputBinding> & OutputDeletionStore> {
  const captured = captureOptions(options);
  const partBytes = partSize(seam);
  const cache = captured.cache ? await ReadCache.open(captured.cache) : undefined;
  const { client: s3, io } = connect(captured.store, seam);
  const owner = new S3OutputStore(s3, () => io.close(), partBytes, new ObjectProof(captured.moved), cache);
  if (!ownProcess(owner)) {
    io.close();
    throw new OutputByteError('busy');
  }
  const native = seam?.nativePort
    ? { nativePort: seam.nativePort, ...(seam.clock ? { clock: seam.clock } : {}) }
    : undefined;
  await owner.initialize(captured.staging, native);
  return owner;
}
function partSize(seam: S3Seam | undefined): number {
  const partBytes = seam?.partBytes ?? PART_BYTES;
  if (!Number.isSafeInteger(partBytes) || partBytes < 1 || partBytes > PART_BYTES)
    throw new OutputByteError('invalid_input');
  return partBytes;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function captureOptions(options: S3OutputOptions): S3OutputOptions {
  const optional = ['moved', 'cache'].filter((name) => Object.hasOwn(options, name));
  const captured = fields(options, ['staging', 'store', ...optional]);
  return {
    staging: captured.staging as StagingOptions,
    store: captured.store as S3StoreConfig,
    ...(captured.moved === undefined ? {} : { moved: movedObjects(captured.moved) }),
    ...(captured.cache === undefined ? {} : { cache: cacheOptions(captured.cache) }),
  };
}
function movedObjects(value: unknown): MovedObjects {
  const moved = fields(value, ['operationId', 'movedAtMs']);
  const operationId = moved.operationId;
  const movedAtMs = moved.movedAtMs;
  if (typeof operationId !== 'string' || !UUID.test(operationId)) throw new OutputByteError('invalid_input');
  if (typeof movedAtMs !== 'number' || !Number.isSafeInteger(movedAtMs) || movedAtMs < 0)
    throw new OutputByteError('invalid_input');
  return Object.freeze({ operationId, movedAtMs });
}
function cacheOptions(value: unknown): ReadCacheOptions {
  const cache = fields(value, ['directory', 'floorBytes']);
  const { directory, floorBytes } = cache;
  if (typeof directory !== 'string' || !isAbsolute(directory) || normalize(directory) !== directory)
    throw new OutputByteError('invalid_input');
  if (typeof floorBytes !== 'number' || !Number.isSafeInteger(floorBytes) || floorBytes < 0)
    throw new OutputByteError('invalid_input');
  return Object.freeze({ directory, floorBytes });
}
function bounded(timeoutMs: number): Attempt {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000)
    throw new OutputByteError('invalid_input');
  const signal = AbortSignal.timeout(timeoutMs);
  const started = performance.now();
  return {
    signal,
    check: () => {
      if (signal.aborted) throw new OutputByteError('deadline');
    },
    progress: () => undefined,
    remainingMs: () => Math.max(0, timeoutMs - (performance.now() - started)),
  };
}
async function withClient<T>(
  store: S3StoreConfig,
  input: { timeoutMs: number; seam?: S3Seam },
  work: (client: S3Client, attempt: Attempt) => Promise<T>,
): Promise<T> {
  const attempt = bounded(input.timeoutMs);
  const { client: s3, io } = connect(store, input.seam);
  try {
    return await work(s3, attempt);
  } catch (error) {
    throw byteError(error, attempt);
  } finally {
    io.close();
  }
}
/** The marker probe for startup health (PR S3): `io` when the store cannot be reached. */
export function readS3InstallationMarker(
  store: S3StoreConfig,
  input: { timeoutMs: number; seam?: S3Seam },
): Promise<MarkerState> {
  return withClient(store, input, (s3, attempt) => readMarker(s3, attempt));
}
/** Fresh setup writes the marker once; another installation's marker is `integrity`. */
export function writeS3InstallationMarker(
  store: S3StoreConfig,
  input: { timeoutMs: number; seam?: S3Seam },
): Promise<'created' | 'present'> {
  return withClient(store, input, (s3, attempt) => writeMarker(s3, attempt));
}
