import { encodeJson } from '@beetle/contracts';
import type { OutputBinding } from '../../../domain/output-owner/index.js';
import { OutputByteError } from '../../../ports/output-bytes.js';
import type {
  OutputByteStore,
  OutputFileContext,
  OutputFileJob,
  OutputFileRecord,
  OutputFileReceipt,
} from '../../../ports/output-bytes.js';
import { OUTPUT_DELETION_BYTES } from '../../../ports/output-deletion.js';
import type {
  OutputDeletionIntent,
  OutputDeletionReceipt,
  OutputDeletionRequest,
  OutputDeletionStore,
} from '../../../ports/output-deletion.js';
import { RemoteStaging, captureDeletionIntent, deletionPreparation, runRecord } from '../files/outputs/index.js';
import type { Claim, RemoteCapture, RemoteJob } from '../files/outputs/index.js';
import type { S3Target } from './config.js';
import { objectKey } from './config.js';
import type { ObjectHead, S3Client } from './client.js';
import { S3Error, byteError } from './errors.js';
import { readMarker } from './marker.js';
import { deletionNamespace, publishedIdentity } from './identity.js';
import { metadata, upload } from './publish.js';
import { objectMissing, readObject, verifyContent } from './read.js';
import { singlePartMatches } from './moved.js';
import type { ObjectProof } from './moved.js';
import { captureRange, captureRemoval } from './capture.js';
import { cachedRead } from './read-cache.js';
import type { ReadCache } from './read-cache.js';

/** DELETE is repeated at most this often before absence must be proven by HEAD 404. */
const DELETE_ATTEMPTS = 3;

function invalid(): never {
  throw new OutputByteError('invalid_input');
}
function receipt(record: OutputFileRecord<OutputBinding>, identity: string): OutputFileReceipt {
  return { token: record.artifact.token, offset: record.artifact.bytes, phase: 'published', identity };
}
/** Bytes published by this installation for exactly this staged record. */
function requireOwnObject(client: S3Client, record: OutputFileRecord<OutputBinding>, head: ObjectHead): void {
  const expected = metadata({ client, record });
  const own = Object.entries(expected).every(([name, value]) => head.meta[name.slice('x-amz-meta-'.length)] === value);
  if (!own || head.bytes !== record.artifact.bytes) throw new OutputByteError('integrity');
  // A store that cannot report the stored SHA-256 checksum is not supported for publication.
  if (!head.checksum) throw new S3Error('rejected');
}
/**
 * S3 publication on top of the local staging half. Staging (`prepare` of a transferring record,
 * `append`) is the local store's code; `publish` uploads the verified staged file, checks the
 * object by HEAD and only then removes the staged file. Reads are ranged GETs under `If-Match`;
 * removal is DELETE, proven by HEAD 404. Published objects are accepted by `proof`: their identity,
 * or the settled store move's proof (decision 049).
 */
export class S3OutputStore extends RemoteStaging implements OutputByteStore<OutputBinding>, OutputDeletionStore {
  private marker = false;
  constructor(
    private readonly client: S3Client,
    private readonly closeClient: () => void,
    private readonly partBytes: number,
    private readonly proof: ObjectProof,
    /** Decision 068: whole published reads are served from here when present. */
    private readonly cache?: ReadCache,
  ) {
    super();
  }
  private get target(): S3Target {
    return this.client.target;
  }
  /** Runs one remote job and maps every failure to the port's fixed codes. */
  private job<T>(
    context: OutputFileContext,
    capture: (claim: Claim) => (job: RemoteJob) => Promise<T>,
    paced = false,
  ): OutputFileJob<T> {
    const mapped: RemoteCapture<T> = (claim) => {
      const work = capture(claim);
      return async (job) => {
        try {
          return await work(job);
        } catch (error) {
          if (error instanceof S3Error && error.kind === 'missing') throw byteError(await this.missing(job), job);
          throw byteError(error, job);
        }
      };
    };
    return this.remote(context, mapped, paced);
  }
  private async missing(job: RemoteJob): Promise<unknown> {
    try {
      return await objectMissing(this.client, job);
    } catch (error) {
      return error;
    }
  }
  /** Writes need this installation's marker; seen once, it is trusted for the store's life. */
  private async requireMarker(job: RemoteJob): Promise<void> {
    if (this.marker) return;
    const state = await readMarker(this.client, job);
    if (state !== 'present') throw new OutputByteError(state === 'absent' ? 'io' : 'integrity');
    this.marker = true;
  }
  override prepare(
    input: OutputFileRecord<OutputBinding>,
    context: OutputFileContext,
  ): OutputFileJob<OutputFileReceipt> {
    return this.job(context, (claim) => {
      const value = claim(input);
      return async (job) => {
        if (value.artifact.phase === 'transferring') return job.prepareStaging(value);
        if (value.artifact.phase === 'published') return this.published(job, value);
        if (value.artifact.writer === null || value.artifact.identity === null) invalid();
        if (await this.client.head(objectKey(this.target, value), job)) return this.publishWork(job, value);
        if (!(await job.source(value))) throw new OutputByteError('custody_missing');
        return job.stagedReceipt(value);
      };
    });
  }
  private async published(job: RemoteJob, value: OutputFileRecord<OutputBinding>): Promise<OutputFileReceipt> {
    if (value.artifact.writer !== null || value.artifact.identity === null) invalid();
    await job.requireUnstaged(value);
    await this.proof.verified(this.client, value, objectKey(this.target, value), job);
    return receipt(value, value.artifact.identity);
  }
  publish(input: OutputFileRecord<OutputBinding>, context: OutputFileContext): OutputFileJob<OutputFileReceipt> {
    return this.job(context, (claim) => {
      const value = claim(input);
      if (value.artifact.phase !== 'publishing' || value.artifact.writer === null) invalid();
      return (job) => this.publishWork(job, value);
    });
  }
  private async publishWork(job: RemoteJob, value: OutputFileRecord<OutputBinding>): Promise<OutputFileReceipt> {
    if (value.artifact.identity === null) throw new OutputByteError('custody_missing');
    await this.requireMarker(job);
    const key = objectKey(this.target, value);
    const source = await job.source(value);
    let head = await this.client.head(key, job);
    if (head) {
      // Replay after a lost reply or a crash before the staged file was removed.
      requireOwnObject(this.client, value, head);
      if (!singlePartMatches(value, head)) await verifyContent(this.client, value, { key, head }, job);
    } else {
      if (!source) throw new OutputByteError('custody_missing');
      const checksum = await upload({
        client: this.client,
        key,
        record: value,
        source,
        attempt: job,
        partBytes: this.partBytes,
      });
      head = (await this.client.head(key, job)) ?? (await objectMissing(this.client, job));
      requireOwnObject(this.client, value, head);
      if (head.checksum !== checksum) throw new OutputByteError('integrity');
    }
    if (source) await job.discard();
    return receipt(value, publishedIdentity(value, this.target, key, head));
  }
  read(input: Parameters<OutputByteStore<OutputBinding>['read']>[0], context: OutputFileContext): OutputFileJob<void> {
    const capture: RemoteCapture<void> = (claim: Claim) => {
      const range = captureRange(input, claim);
      const reserve: unknown = context.freeSpaceReserveBytes;
      // An unusable reserve never admits a fill; the read itself is unaffected.
      const reserveBytes = Number.isSafeInteger(reserve) && (reserve as number) >= 0 ? (reserve as number) : Infinity;
      return async (job) => {
        await job.requireUnstaged(range.record);
        const key = objectKey(this.target, range.record);
        // Each chunk the sink takes is progress: a slow client is not a silent store.
        const sink = async (bytes: Uint8Array) => {
          await range.write(bytes);
          job.progress();
        };
        const fetch = (write: (bytes: Uint8Array) => Promise<void>) =>
          readObject(this.client, range.record, { ...range, key, write }, job, this.proof);
        if (!this.cache) return fetch(sink);
        const { sha256, bytes } = range.record.artifact;
        const cached = { ...range, write: sink, sha256, bytes };
        await cachedRead(this.cache, cached, { check: () => job.check(), reserveBytes }, fetch);
      };
    };
    return this.job(context, capture, input.paced === true);
  }
  prepareRemoval(input: OutputDeletionIntent, context: OutputFileContext): OutputFileJob<OutputDeletionRequest> {
    return this.job(context, (claim) => {
      const intent = captureDeletionIntent(input, (raw) => runRecord(claim(raw)));
      return async (job) => {
        await job.requireUnstaged(intent.record);
        // Nothing was ever uploaded for a damaged artifact; `remove` finds no object under its key.
        if (intent.record.artifact.phase !== 'damaged')
          await this.proof.verified(this.client, intent.record, objectKey(this.target, intent.record), job);
        const namespaceIdentity = deletionNamespace(this.target);
        const result = Object.freeze({
          ...intent,
          namespaceIdentity,
          preparationIdentity: deletionPreparation(intent, namespaceIdentity),
        });
        encodeJson(result, OUTPUT_DELETION_BYTES);
        return result;
      };
    });
  }
  remove(input: OutputDeletionRequest, context: OutputFileContext): OutputFileJob<OutputDeletionReceipt> {
    return this.job(context, (claim) => {
      const request = captureRemoval(input, (raw) => runRecord(claim(raw)), deletionNamespace(this.target));
      return async (job) => {
        // Absence proves nothing in a store that is not the bound one.
        await this.requireMarker(job);
        await job.requireUnstaged(request.record);
        await this.removeObject(job, request.record);
        // A deleted run's bytes leave the read cache too; a shared digest costs only a re-download.
        await this.cache?.drop(request.record.artifact.sha256);
        const result = Object.freeze({ ...request, phase: 'absent' as const });
        encodeJson(result, OUTPUT_DELETION_BYTES);
        return result;
      };
    });
  }
  private async removeObject(job: RemoteJob, record: OutputFileRecord): Promise<void> {
    const key = objectKey(this.target, record);
    let head = await this.client.head(key, job);
    if (!head) return;
    await this.proof.accept(this.client, record, { key, head }, job);
    for (let attempt = 0; head && attempt < DELETE_ATTEMPTS; attempt++) {
      await this.client.delete(key, job);
      head = await this.client.head(key, job);
    }
    if (head) throw new S3Error('unavailable');
  }
  protected override async drain(): Promise<void> {
    try {
      await super.drain();
    } finally {
      this.closeClient();
    }
  }
}
