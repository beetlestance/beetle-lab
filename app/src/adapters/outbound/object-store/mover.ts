import type { OutputBinding } from '../../../domain/output-owner/index.js';
import { OutputByteError } from '../../../ports/output-bytes.js';
import type { OutputFileRecord } from '../../../ports/output-bytes.js';
import type { StagedSource } from '../files/outputs/index.js';
import { objectKey } from './config.js';
import type { S3StoreConfig } from './config.js';
import type { ObjectHead, S3Client } from './client.js';
import { connect } from './connection.js';
import type { S3Seam } from './connection.js';
import { S3Error, byteError } from './errors.js';
import type { Attempt } from './errors.js';
import { publishedIdentity } from './identity.js';
import { writeMarker } from './marker.js';
import { ObjectProof, movedMetadata, singlePartMatches } from './moved.js';
import type { MovedObjects } from './moved.js';
import { PART_BYTES, upload } from './publish.js';
import { objectMissing, readObject, verifyContent } from './read.js';

/** No-progress window of one request sequence; every answer renews it. */
const WINDOW_MS = 60_000;

/** The caller's cancellation and monotonic deadline (`performance.now()` milliseconds). */
export interface MoveOperation {
  readonly signal: AbortSignal;
  readonly deadline: number;
}
/** An existing object under the key that is not the same artefact: the move stops (decision 049). */
export class ArtefactConflictError extends Error {
  readonly code = 'conflict';
  constructor() {
    super('Existing object is a different artefact');
    this.name = 'ArtefactConflictError';
  }
}
/** `copied`: uploaded by this move; `kept`: the same artefact was already there. */
export interface PlacedObject {
  readonly status: 'copied' | 'kept';
  /** The object's `Last-Modified` when the move's proof will accept it; null when its identity does. */
  readonly lastModified: number | null;
}
/** The S3 half of `setup store move artefacts` (decision 049); errors are `OutputByteError` codes. */
export interface S3ArtefactMover {
  /** Writes this installation's marker, or accepts it; another installation's is `ArtefactConflictError`. */
  claim(operation: MoveOperation): Promise<'created' | 'present'>;
  /** Streams a published object to `write` after its identity or move proof; SHA-256 checked. */
  read(
    record: OutputFileRecord<OutputBinding>,
    write: (bytes: Uint8Array) => Promise<void>,
    operation: MoveOperation,
  ): Promise<void>;
  /** Copies verified bytes under the record's key for move `operationId`, or accepts the same artefact. */
  place(
    record: OutputFileRecord<OutputBinding>,
    source: StagedSource,
    operationId: string,
    operation: MoveOperation,
  ): Promise<PlacedObject>;
  close(): void;
}
function attemptFor(operation: MoveOperation): Attempt {
  let renewed = performance.now();
  const end = () => Math.min(operation.deadline, renewed + WINDOW_MS);
  return {
    signal: operation.signal,
    check: () => {
      if (operation.signal.aborted) throw new OutputByteError('cancelled');
      if (performance.now() >= end()) throw new OutputByteError('deadline');
    },
    progress: () => {
      renewed = performance.now();
    },
    remainingMs: () => Math.max(0, end() - performance.now()),
  };
}
async function run<T>(operation: MoveOperation, work: (attempt: Attempt) => Promise<T>): Promise<T> {
  const attempt = attemptFor(operation);
  try {
    attempt.check();
    return await work(attempt);
  } catch (error) {
    if (error instanceof ArtefactConflictError) throw error;
    throw byteError(error, attempt);
  }
}
/** The same artefact as the record: this installation's metadata, its length and its SHA-256. */
async function sameArtefact(
  client: S3Client,
  record: OutputFileRecord<OutputBinding>,
  input: { key: string; head: ObjectHead },
  attempt: Attempt,
): Promise<void> {
  const meta = input.head.meta;
  const own =
    meta['beetle-token'] === record.artifact.token &&
    meta['beetle-sha256'] === record.artifact.sha256 &&
    meta['beetle-installation'] === client.target.installationId;
  if (!own || input.head.bytes !== record.artifact.bytes || !input.head.checksum) throw new ArtefactConflictError();
  if (singlePartMatches(record, input.head)) return;
  try {
    await verifyContent(client, record, input, attempt);
  } catch (error) {
    if (error instanceof OutputByteError && error.code === 'integrity') throw new ArtefactConflictError();
    throw error;
  }
}
class Mover implements S3ArtefactMover {
  private readonly proof: ObjectProof;
  constructor(
    private readonly client: S3Client,
    private readonly closeIo: () => void,
    private readonly partBytes: number,
    moved: MovedObjects | undefined,
  ) {
    this.proof = new ObjectProof(moved);
  }
  claim(operation: MoveOperation): Promise<'created' | 'present'> {
    return run(operation, async (attempt) => {
      try {
        return await writeMarker(this.client, attempt);
      } catch (error) {
        if (error instanceof S3Error && error.kind === 'integrity') throw new ArtefactConflictError();
        throw error;
      }
    });
  }
  read(
    record: OutputFileRecord<OutputBinding>,
    write: (bytes: Uint8Array) => Promise<void>,
    operation: MoveOperation,
  ): Promise<void> {
    return run(operation, async (attempt) => {
      const key = objectKey(this.client.target, record);
      const input = { key, start: 0, endExclusive: record.artifact.bytes, write };
      await readObject(this.client, record, input, attempt, this.proof);
    });
  }
  place(
    record: OutputFileRecord<OutputBinding>,
    source: StagedSource,
    operationId: string,
    operation: MoveOperation,
  ): Promise<PlacedObject> {
    return run(operation, async (attempt) => {
      const key = objectKey(this.client.target, record);
      const found = await this.client.head(key, attempt);
      const kept = found ? await this.existing(record, { key, head: found }, operationId, attempt) : undefined;
      if (kept) return kept;
      const checksum = await upload({
        client: this.client,
        key,
        record,
        source,
        attempt,
        partBytes: this.partBytes,
        move: operationId,
        ...(found ? { replace: found.etag } : {}),
      });
      const head = (await this.client.head(key, attempt)) ?? (await objectMissing(this.client, attempt));
      const ours = movedMetadata(head, record, this.client.target.installationId, operationId);
      if (!ours || head.bytes !== record.artifact.bytes || head.checksum !== checksum)
        throw new OutputByteError('integrity');
      return { status: 'copied', lastModified: modified(head) };
    });
  }
  /**
   * An object already under the key: kept when its identity is the record's or this move put it
   * there; the same artefact from an earlier move is replaced (undefined); anything else stops.
   */
  private async existing(
    record: OutputFileRecord<OutputBinding>,
    input: { key: string; head: ObjectHead },
    operationId: string,
    attempt: Attempt,
  ): Promise<PlacedObject | undefined> {
    if (publishedIdentity(record, this.client.target, input.key, input.head) === record.artifact.identity)
      return { status: 'kept', lastModified: null };
    await sameArtefact(this.client, record, input, attempt);
    return input.head.meta['beetle-move'] === operationId
      ? { status: 'kept', lastModified: modified(input.head) }
      : undefined;
  }
  close(): void {
    this.closeIo();
  }
}
/** The move proof needs `Last-Modified`; a store that omits it cannot hold moved objects. */
function modified(head: ObjectHead): number {
  if (head.lastModified === null) throw new S3Error('rejected');
  return head.lastModified;
}
/**
 * Opens the S3 side of an artefact move. `moved` is the earlier move whose copies the source
 * bucket still holds under their local identity. Opening makes no network call.
 */
export function openS3ArtefactMover(
  store: S3StoreConfig,
  options: { readonly moved?: MovedObjects; readonly seam?: S3Seam } = {},
): S3ArtefactMover {
  const partBytes = options.seam?.partBytes ?? PART_BYTES;
  if (!Number.isSafeInteger(partBytes) || partBytes < 1 || partBytes > PART_BYTES)
    throw new OutputByteError('invalid_input');
  const { client, io } = connect(store, options.seam);
  return new Mover(client, () => io.close(), partBytes, options.moved);
}
