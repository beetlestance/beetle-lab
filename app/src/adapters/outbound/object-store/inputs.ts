import { createHash } from 'node:crypto';
import { InputByteError } from '../../../ports/input-bytes.js';
import type {
  InputByteContext,
  InputByteJob,
  InputByteStore,
  InputContentRange,
  InputContentSink,
} from '../../../ports/input-bytes.js';
import { INPUT_CHUNK_BYTES } from '../../../ports/inputs.js';
import type { InputRecord } from '../../../ports/inputs.js';
import { inputPublicationPath } from '../files/inputs/index.js';
import type { LocalInputBytes } from '../files/inputs/index.js';
import type { S3Client } from './client.js';
import { inputKey } from './config.js';
import type { S3StoreConfig } from './config.js';
import { connect } from './connection.js';
import type { S3Seam } from './connection.js';
import { S3Error } from './errors.js';
import type { Attempt } from './errors.js';
import { readMarker } from './marker.js';
import { ConsumerError, TransportError } from './transport.js';

/** One job's whole budget; inputs are at most 8 MiB, so a single request moves each one. */
const JOB_MS = 60_000;
const DELETE_ATTEMPTS = 3;
const KINDS: Readonly<Record<S3Error['kind'], InputByteError['code']>> = {
  unavailable: 'io',
  denied: 'io',
  expired: 'io',
  rejected: 'io',
  credentials: 'io',
  missing: 'custody_missing',
  changed: 'integrity',
  integrity: 'integrity',
};
function inputError(error: unknown, attempt: Attempt): InputByteError {
  if (error instanceof InputByteError) return error;
  if (error instanceof ConsumerError) return inputError(error.reason, attempt);
  if (error instanceof S3Error) return new InputByteError(KINDS[error.kind]);
  if (error instanceof TransportError && error.kind === 'aborted') {
    try {
      attempt.check();
    } catch (reason) {
      return inputError(reason, attempt);
    }
    return new InputByteError('cancelled');
  }
  return new InputByteError('io');
}
function attemptFor(context: InputByteContext): Attempt {
  const signal = context.signal
    ? AbortSignal.any([context.signal, AbortSignal.timeout(JOB_MS)])
    : AbortSignal.timeout(JOB_MS);
  const started = performance.now();
  return {
    signal,
    check: () => {
      if (!signal.aborted) return;
      throw new InputByteError(context.signal?.aborted ? 'cancelled' : 'io');
    },
    progress: () => undefined,
    remainingMs: () => Math.max(0, JOB_MS - (performance.now() - started)),
  };
}
/** The local jobs one store job starts; their originals settle with it. */
class Spawned {
  readonly settles: Promise<void>[] = [];
  local<T>(job: InputByteJob<T>): Promise<T> {
    this.settles.push(job.settled);
    return job.result;
  }
}
function job<T>(context: InputByteContext, work: (attempt: Attempt, spawned: Spawned) => Promise<T>): InputByteJob<T> {
  const attempt = attemptFor(context);
  const spawned = new Spawned();
  const result = Promise.resolve()
    .then(() => work(attempt, spawned))
    .catch((error: unknown) => {
      throw inputError(error, attempt);
    });
  const settled = result
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => Promise.all(spawned.settles))
    .then(() => undefined);
  return { result, settled };
}
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
function range(value: InputContentRange, bytes: number): InputContentRange {
  const { start, endExclusive } = value;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(endExclusive)) throw new InputByteError('invalid_input');
  if (start < 0 || endExclusive < start || endExclusive > bytes) throw new InputByteError('invalid_input');
  return { start, endExclusive };
}
/** An `InputByteStore` that stages locally and publishes to S3 (decision 044): the store holds the only published copy. */
export interface S3InputBytes extends InputByteStore {
  /** Publishes already verified bytes, as migration of a pre-existing local input needs. */
  adopt(record: InputRecord, bytes: Uint8Array, context: InputByteContext): InputByteJob<void>;
  close(): void;
}
export function openS3InputBytes(
  options: { local: LocalInputBytes; store: S3StoreConfig },
  seam?: S3Seam,
): S3InputBytes {
  const { client, io } = connect(options.store, seam);
  return new S3Inputs(client, options.local, () => io.close());
}
class S3Inputs implements S3InputBytes {
  private marker = false;
  constructor(
    private readonly client: S3Client,
    private readonly local: LocalInputBytes,
    readonly close: () => void,
  ) {}
  private key(record: InputRecord): string {
    return inputKey(this.client.target, inputPublicationPath(record));
  }
  private async requireMarker(attempt: Attempt): Promise<void> {
    if (this.marker) return;
    const state = await readMarker(this.client, attempt);
    if (state !== 'present') throw new InputByteError(state === 'absent' ? 'io' : 'integrity');
    this.marker = true;
  }
  prepare = (record: InputRecord, context: InputByteContext) => this.local.prepare(record, context);
  append: InputByteStore['append'] = (record, offset, source, context) =>
    this.local.append(record, offset, source, context);
  private headers(record: InputRecord): Record<string, string> {
    return {
      'x-amz-meta-beetle-sha256': record.sha256,
      'x-amz-meta-beetle-installation': this.client.target.installationId,
    };
  }
  /** The object under the key is exactly this input's: size, recorded SHA-256 and installation, and the stored checksum or one full read. */
  private async proven(record: InputRecord, key: string, attempt: Attempt): Promise<boolean> {
    const head = await this.client.head(key, attempt);
    if (!head) return false;
    const own = Object.entries(this.headers(record)).every(
      ([name, value]) => head.meta[name.slice('x-amz-meta-'.length)] === value,
    );
    if (!own || head.bytes !== record.bytes) throw new InputByteError('integrity');
    if (head.checksum !== Buffer.from(record.sha256, 'hex').toString('base64')) await this.fetch(record, key, attempt);
    return true;
  }
  /** The whole object, checked against the record's size and SHA-256 before anything is used. */
  private async fetch(record: InputRecord, key: string, attempt: Attempt): Promise<Buffer> {
    const reply = await this.client.send({ method: 'GET', key, accept: [200], maxBytes: record.bytes }, attempt);
    if (reply.body.length !== record.bytes || digest(reply.body) !== record.sha256)
      throw new InputByteError('integrity');
    return reply.body;
  }
  private async put(record: InputRecord, bytes: Uint8Array, attempt: Attempt): Promise<void> {
    if (bytes.length !== record.bytes || digest(bytes) !== record.sha256) throw new InputByteError('integrity');
    const key = this.key(record);
    await this.requireMarker(attempt);
    if (!(await this.proven(record, key, attempt))) {
      try {
        await this.client.send(
          {
            method: 'PUT',
            key,
            headers: {
              ...this.headers(record),
              'if-none-match': '*',
              'x-amz-checksum-sha256': Buffer.from(record.sha256, 'hex').toString('base64'),
            },
            body: bytes,
            payloadHash: record.sha256,
            accept: [200],
          },
          attempt,
        );
      } catch (error) {
        // A lost reply of an earlier attempt: the HEAD that follows decides.
        if (!(error instanceof S3Error && error.kind === 'changed')) throw error;
      }
      if (!(await this.proven(record, key, attempt))) throw new InputByteError('custody_missing');
    }
  }
  private async staged(record: InputRecord, context: InputByteContext, spawned: Spawned): Promise<Buffer> {
    if (record.bytes === 0) return Buffer.alloc(0);
    const chunks: Uint8Array[] = [];
    await spawned.local(this.local.readStaged(record, { write: async (chunk) => void chunks.push(chunk) }, context));
    return Buffer.concat(chunks);
  }
  publish(record: InputRecord, context: InputByteContext): InputByteJob<void> {
    return job(context, async (attempt, spawned) => {
      const key = this.key(record);
      await this.requireMarker(attempt);
      // A replay after a lost reply or a crash before the staged file was removed finds the object.
      if (!(await this.proven(record, key, attempt)))
        await this.put(record, await this.staged(record, context, spawned), attempt);
      await spawned.local(this.local.unstage(record, context));
    });
  }
  adopt(record: InputRecord, bytes: Uint8Array, context: InputByteContext): InputByteJob<void> {
    return job(context, (attempt) => this.put(record, bytes, attempt));
  }
  read(
    record: InputRecord,
    request: InputContentRange,
    sink: InputContentSink,
    context: InputByteContext,
  ): InputByteJob<void> {
    return job(context, async (attempt, spawned) => {
      if (record.state !== 'published') throw new InputByteError('invalid_input');
      const wanted = range(request, record.bytes);
      let bytes: Buffer;
      try {
        bytes = await this.fetch(record, this.key(record), attempt);
      } catch (error) {
        if (!(error instanceof S3Error && error.kind === 'missing')) throw error;
        // An input published before the store was bound and not yet adopted.
        return spawned.local(this.local.read(record, wanted, sink, context));
      }
      for (let position = wanted.start; position < wanted.endExclusive; position += INPUT_CHUNK_BYTES) {
        attempt.check();
        await sink.write(bytes.subarray(position, Math.min(position + INPUT_CHUNK_BYTES, wanted.endExclusive)));
      }
    });
  }
  remove(record: InputRecord, context: InputByteContext): InputByteJob<void> {
    return job(context, async (attempt, spawned) => {
      if (record.state !== 'deleting') throw new InputByteError('invalid_input');
      const key = this.key(record);
      await this.requireMarker(attempt);
      let head = await this.client.head(key, attempt);
      for (let tries = 0; head && tries < DELETE_ATTEMPTS; tries++) {
        await this.client.delete(key, attempt);
        head = await this.client.head(key, attempt);
      }
      if (head) throw new InputByteError('io');
      await spawned.local(this.local.remove(record, context));
    });
  }
}
