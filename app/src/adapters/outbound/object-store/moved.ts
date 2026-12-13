import type { OutputBinding } from '../../../domain/output-owner/index.js';
import { OutputByteError } from '../../../ports/output-bytes.js';
import type { OutputFileRecord } from '../../../ports/output-bytes.js';
import type { ObjectHead, S3Client } from './client.js';
import type { Attempt } from './errors.js';
import { publishedIdentity } from './identity.js';
import { objectMissing, verifyContent } from './read.js';
import type { HeadProof } from './read.js';

/** The settled store move that copied local artefacts into this bucket (decision 049). */
export interface MovedObjects {
  readonly operationId: string;
  /** The move's switch time; a copied object was last modified no later than this. */
  readonly movedAtMs: number;
}
const PINS_PER_START = 4096;

/** A single-part checksum is the whole-object SHA-256; a composite one needs a full read. */
export function singlePartMatches(record: OutputFileRecord<OutputBinding>, head: ObjectHead): boolean {
  return (
    !head.checksum.includes('-') && head.checksum === Buffer.from(record.artifact.sha256, 'hex').toString('base64')
  );
}
/** The metadata a move writes: the record's token and SHA-256, this installation and the move. */
export function movedMetadata(
  head: ObjectHead,
  record: OutputFileRecord<OutputBinding>,
  installationId: string,
  operationId: string,
): boolean {
  const meta = head.meta;
  return (
    meta['beetle-token'] === record.artifact.token &&
    meta['beetle-sha256'] === record.artifact.sha256 &&
    meta['beetle-installation'] === installationId &&
    meta['beetle-move'] === operationId
  );
}
/**
 * Accepts a published object for its record. The recorded identity is never rewritten, so an
 * object a store move copied from local disk carries the local identity. With the move's
 * fact, such an object is accepted when its metadata names the record, this installation and
 * the move, it was last modified no later than the switch, its length matches, and either its
 * single-part checksum is the record's SHA-256 or one full SHA-256 read matched during this
 * start (pinned to its ETag). Anything else keeps the strict identity rule (`integrity`).
 */
export class ObjectProof implements HeadProof {
  private readonly pins = new Map<string, string>();
  constructor(private readonly moved?: MovedObjects) {}
  async verified(
    client: S3Client,
    record: OutputFileRecord<OutputBinding>,
    key: string,
    attempt: Attempt,
  ): Promise<ObjectHead> {
    const head = (await client.head(key, attempt)) ?? (await objectMissing(client, attempt));
    await this.accept(client, record, { key, head }, attempt);
    return head;
  }
  async accept(
    client: S3Client,
    record: OutputFileRecord<OutputBinding>,
    input: { key: string; head: ObjectHead },
    attempt: Attempt,
  ): Promise<void> {
    const { key, head } = input;
    if (head.bytes !== record.artifact.bytes) throw new OutputByteError('integrity');
    if (publishedIdentity(record, client.target, key, head) === record.artifact.identity) return;
    if (!this.movedObject(client, record, head)) throw new OutputByteError('integrity');
    if (singlePartMatches(record, head) || this.pins.get(key) === head.etag) return;
    await verifyContent(client, record, input, attempt);
    this.pin(key, head.etag);
  }
  private movedObject(client: S3Client, record: OutputFileRecord<OutputBinding>, head: ObjectHead): boolean {
    const moved = this.moved;
    return (
      moved !== undefined &&
      movedMetadata(head, record, client.target.installationId, moved.operationId) &&
      head.lastModified !== null &&
      head.lastModified <= moved.movedAtMs
    );
  }
  private pin(key: string, etag: string): void {
    if (!this.pins.has(key) && this.pins.size >= PINS_PER_START)
      this.pins.delete(this.pins.keys().next().value as string);
    this.pins.set(key, etag);
  }
}
