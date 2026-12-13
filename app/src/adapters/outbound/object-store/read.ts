import { createHash } from 'node:crypto';
import type { OutputBinding } from '../../../domain/output-owner/index.js';
import { OutputByteError } from '../../../ports/output-bytes.js';
import type { OutputFileRecord } from '../../../ports/output-bytes.js';
import type { ObjectHead, S3Client } from './client.js';
import { MAX_ATTEMPTS, sleep } from './client.js';
import { S3Error, s3Fail } from './errors.js';
import type { Attempt } from './errors.js';
import { TransportError } from './transport.js';
import { readMarker } from './marker.js';
import { publishedIdentity } from './identity.js';

/** One ranged GET covers at most 8 MiB; a failed segment resumes from the last byte delivered. */
export const SEGMENT_BYTES = 8 * 1024 * 1024;
const BACKOFF_MS = [100, 400];

export interface ObjectRange {
  readonly key: string;
  readonly etag: string;
  readonly bytes: number;
  readonly start: number;
  readonly endExclusive: number;
}
/**
 * An object absent under its key. Decision 044: missing under this installation's marker is
 * `integrity`; with the marker gone or unreadable the store is not the bound one, so `io`.
 */
export async function objectMissing(client: S3Client, attempt: Attempt): Promise<never> {
  const marker = await readMarker(client, attempt);
  throw new OutputByteError(marker === 'present' ? 'integrity' : 'io');
}
function retryable(error: unknown): boolean {
  if (error instanceof S3Error) return error.kind === 'unavailable';
  return error instanceof TransportError && (error.kind === 'network' || error.kind === 'timeout');
}
function contentRange(value: unknown, range: ObjectRange, first: number, last: number): void {
  if (value !== `bytes ${first}-${last - 1}/${range.bytes}`) s3Fail('integrity');
}
/**
 * Streams `[start, endExclusive)` with `If-Match` on the verified ETag, so a replaced object
 * fails as `changed` (412) instead of mixing bytes. A truncated transfer resumes from the
 * next undelivered byte; three failures without progress end the read.
 */
export async function streamObject(
  client: S3Client,
  range: ObjectRange,
  consume: (bytes: Uint8Array) => Promise<void>,
  attempt: Attempt,
): Promise<void> {
  let offset = range.start;
  let failures = 0;
  while (offset < range.endExclusive) {
    const first = offset;
    const last = Math.min(offset + SEGMENT_BYTES, range.endExclusive);
    try {
      const reply = await client.send(
        {
          method: 'GET',
          key: range.key,
          headers: { range: `bytes=${first}-${last - 1}`, 'if-match': range.etag },
          accept: [206],
          maxBytes: last - first,
          onChunk: async (bytes) => {
            await consume(bytes);
            offset += bytes.byteLength;
            attempt.check();
          },
        },
        attempt,
      );
      contentRange(reply.headers['content-range'], range, first, last);
      // A complete reply of the wrong length is the store's claim, not a lost connection.
      if (offset !== last) s3Fail('integrity');
      failures = 0;
    } catch (error) {
      failures = offset > first ? 1 : failures + 1;
      if (!retryable(error) || failures >= MAX_ATTEMPTS) throw error;
      await sleep(Math.min(BACKOFF_MS[failures - 1] ?? 400, attempt.remainingMs()), attempt.signal);
    }
  }
}
/** How a published object is accepted for a record: by identity, or by a move's proof (`moved.ts`). */
export interface HeadProof {
  verified(
    client: S3Client,
    record: OutputFileRecord<OutputBinding>,
    key: string,
    attempt: Attempt,
  ): Promise<ObjectHead>;
}
/** HEAD, then the object's live identity must equal the recorded one. */
export async function verifiedHead(
  client: S3Client,
  record: OutputFileRecord<OutputBinding>,
  key: string,
  attempt: Attempt,
): Promise<ObjectHead> {
  const head = (await client.head(key, attempt)) ?? (await objectMissing(client, attempt));
  if (head.bytes !== record.artifact.bytes) throw new OutputByteError('integrity');
  if (publishedIdentity(record, client.target, key, head) !== record.artifact.identity)
    throw new OutputByteError('integrity');
  return head;
}
/** Full SHA-256 of the object as stored, compared with the record. */
export async function verifyContent(
  client: S3Client,
  record: OutputFileRecord<OutputBinding>,
  input: { key: string; head: ObjectHead },
  attempt: Attempt,
): Promise<void> {
  const hash = createHash('sha256');
  const bytes = input.head.bytes;
  const range = { key: input.key, etag: input.head.etag, bytes, start: 0, endExclusive: bytes };
  await streamObject(client, range, async (chunk) => void hash.update(chunk), attempt);
  if (hash.digest('hex') !== record.artifact.sha256) throw new OutputByteError('integrity');
}
/** A published read: identity (or a move's proof) first, then ranged GETs; a whole-object read also checks SHA-256. */
export async function readObject(
  client: S3Client,
  record: OutputFileRecord<OutputBinding>,
  input: { key: string; start: number; endExclusive: number; write(bytes: Uint8Array): Promise<void> },
  attempt: Attempt,
  proof: HeadProof,
): Promise<void> {
  const head = await proof.verified(client, record, input.key, attempt);
  const whole = input.start === 0 && input.endExclusive === head.bytes;
  const hash = whole ? createHash('sha256') : undefined;
  const range = {
    key: input.key,
    etag: head.etag,
    bytes: head.bytes,
    start: input.start,
    endExclusive: input.endExclusive,
  };
  await streamObject(
    client,
    range,
    async (chunk) => {
      hash?.update(chunk);
      await input.write(chunk);
    },
    attempt,
  );
  if (hash && hash.digest('hex') !== record.artifact.sha256) throw new OutputByteError('integrity');
}
