import { lstat, rm } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';
import type { OutputBinding } from '../../domain/output-owner/index.js';
import type { OutputByteStore, OutputFileJob } from '../../ports/output-bytes.js';
import type { OutputDeletionStore } from '../../ports/output-deletion.js';
import { openLocalOutputBytes } from '../../adapters/outbound/files/outputs/index.js';
import { openS3OutputBytes } from '../../adapters/outbound/object-store/index.js';
import type { S3Seam, S3StoreConfig } from '../../adapters/outbound/object-store/index.js';
import { initializePrivateRoots } from '../private-roots.js';
import { readMovedOutputs } from './move-fact.js';
import { METADATA_FLOOR_BYTES } from '../metadata-floor.js';

/** Decision 068: the S3 read cache, disposable, beside `outputs/` and outside backups and copies. */
export const READ_CACHE_DIRECTORY = 'chart-cache';

export type OutputFiles = OutputByteStore<OutputBinding> & OutputDeletionStore;
/**
 * The external artefact store the selector's binding names (decision 044). Absent, outputs are
 * published to local files exactly as before. `health` sees every remote job's outcome.
 */
export interface ExternalOutputStore {
  readonly kind: 's3';
  readonly config: S3StoreConfig;
  readonly health: { observe(error?: unknown): void; state(): 'reachable' | 'unreachable' };
  /** Private fault seam for tests; production passes none. */
  readonly seam?: S3Seam;
}

/** Existing namespaces never authorize creation of a replacement lease. An
 * interrupted first initialization fails explicitly on the next startup. */
export async function outputRoots(dataRoot: string) {
  if (typeof dataRoot !== 'string' || !isAbsolute(dataRoot) || normalize(dataRoot) !== dataRoot)
    throw new Error('Invalid output root');
  const directory = join(dataRoot, 'outputs');
  let createLease = false;
  try {
    await lstat(directory);
  } catch (error) {
    if (error === null || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error;
    createLease = true;
  }
  const roots = await initializePrivateRoots(directory);
  return { ...roots, leasePath: join(directory, 'namespace.sqlite'), createLease };
}

/**
 * The installation's output byte store: local files, or S3 publication over the same local
 * staging roots and lease. Staging always stays local, so a move bound applies to both. An
 * artefact move still copying refuses (`store_move_required`); a switched move into S3 lets the
 * adapter accept the objects it copied (decision 049).
 */
export async function openOutputFiles(dataRoot: string, store?: ExternalOutputStore): Promise<OutputFiles> {
  const moved = await readMovedOutputs(dataRoot);
  const roots = await outputRoots(dataRoot);
  const staging = moved.movedAtNs === undefined ? roots : { ...roots, movedAtNs: moved.movedAtNs };
  const cacheDirectory = join(dataRoot, READ_CACHE_DIRECTORY);
  if (!store) {
    // Local files need no cache; one left by an earlier S3 binding only holds space.
    await rm(cacheDirectory, { recursive: true, force: true });
    return openLocalOutputBytes(staging);
  }
  if (store.kind !== 's3') throw new Error('Invalid artefact store');
  const options = {
    staging,
    store: store.config,
    ...(moved.s3 ? { moved: moved.s3 } : {}),
    cache: { directory: cacheDirectory, floorBytes: METADATA_FLOOR_BYTES },
  };
  return observed(await openS3OutputBytes(options, store.seam), store.health);
}

/**
 * Reports each remote job's settled outcome to the store's health; results pass through
 * unchanged. `prepare` of a transferring record is local only, so only its failures count.
 */
function observed(files: OutputFiles, health: ExternalOutputStore['health']): OutputFiles {
  const watch = <T>(job: OutputFileJob<T>, proves = true): OutputFileJob<T> => {
    job.result.then(
      () => (proves ? health.observe() : undefined),
      (error: unknown) => health.observe(error),
    );
    return job;
  };
  const wrapped: OutputFiles = {
    prepare: (record, context) => watch(files.prepare(record, context), false),
    append: (request, context) => files.append(request, context),
    discard: (record, context) => files.discard(record, context),
    publish: (record, context) => watch(files.publish(record, context)),
    read: (request, context) => watch(files.read(request, context)),
    prepareRemoval: (intent, context) => watch(files.prepareRemoval(intent, context)),
    remove: (request, context) => watch(files.remove(request, context)),
    close: () => files.close(),
  };
  return Object.freeze(wrapped);
}
