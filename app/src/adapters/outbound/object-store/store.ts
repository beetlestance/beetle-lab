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
import type { Claim, RemoteJob } from '../files/outputs/index.js';
import type { S3Target } from './config.js';
import { objectKey } from './config.js';
import type { ObjectHead, S3Client } from './client.js';
import { S3Error, byteError } from './errors.js';
import { readMarker } from './marker.js';
import { deletionNamespace, publishedIdentity } from './identity.js';
import { metadata, upload } from './publish.js';
import { objectMissing, readObject, verifiedHead, verifyContent } from './read.js';
import { captureRange, captureRemoval } from './capture.js';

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
/** A single-part checksum is the whole-object SHA-256; a composite one needs a full read. */
function singlePartMatches(record: OutputFileRecord<OutputBinding>, head: ObjectHead): boolean {
  return (
    !head.checksum.includes('-') && head.checksum === Buffer.from(record.artifact.sha256, 'hex').toString('base64')
  );
}
/**
 * S3 publication on top of the local staging half. Staging (`prepare` of a transferring record,
 * `append`) is the local store's code; `publish` uploads the verified staged file, checks the
 * object by HEAD and only then removes the staged file. Reads are ranged GETs under `If-Match`;
 * removal is DELETE, proven by HEAD 404.
 */
export class S3OutputStore extends RemoteStaging implements OutputByteStore<OutputBinding>, OutputDeletionStore {
  private marker = false;
  constructor(
    private readonly client: S3Client,
    private readonly closeClient: () => void,
    private readonly partBytes: number,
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
  ): OutputFileJob<T> {
    return this.remote(context, (claim) => {
      const work = capture(claim);
      return async (job) => {
        try {
          return await work(job);
        } catch (error) {
          if (error instanceof S3Error && error.kind === 'missing') throw byteError(await this.missing(job), job);
          throw byteError(error, job);
        }
      };
    });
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
    const key = objectKey(this.target, value);
    await verifiedHead(this.client, value, key, job);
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
    return this.job(context, (claim) => {
      const range = captureRange(input, claim);
      return async (job) => {
        await job.requireUnstaged(range.record);
        const key = objectKey(this.target, range.record);
        await readObject(this.client, range.record, { ...range, key }, job);
      };
    });
  }
  prepareRemoval(input: OutputDeletionIntent, context: OutputFileContext): OutputFileJob<OutputDeletionRequest> {
    return this.job(context, (claim) => {
      const intent = captureDeletionIntent(input, (raw) => runRecord(claim(raw)));
      return async (job) => {
        await job.requireUnstaged(intent.record);
        await verifiedHead(this.client, intent.record, objectKey(this.target, intent.record), job);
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
    if (publishedIdentity(record, this.target, key, head) !== record.artifact.identity)
      throw new OutputByteError('integrity');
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
