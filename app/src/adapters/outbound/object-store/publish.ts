import { createHash } from 'node:crypto';
import type { OutputBinding } from '../../../domain/output-owner/index.js';
import { OutputByteError } from '../../../ports/output-bytes.js';
import type { OutputFileRecord } from '../../../ports/output-bytes.js';
import type { StagedSource } from '../files/outputs/index.js';
import type { S3Client } from './client.js';
import { S3Error, s3Fail } from './errors.js';
import type { Attempt } from './errors.js';

/** Single PUT up to one part; larger objects are multipart in parts of this size. */
export const PART_BYTES = 8 * 1024 * 1024;
export const MAX_PARTS = 10_000;
const READ_BYTES = 65_536;
/** Aborting a failed multipart upload is best effort, bounded apart from the failed job. */
const ABORT_MS = 2_000;

export interface Upload {
  readonly client: S3Client;
  readonly key: string;
  readonly record: OutputFileRecord<OutputBinding>;
  readonly source: StagedSource;
  readonly attempt: Attempt;
  /** `PART_BYTES` in production; tests use a smaller part against the fake store. */
  readonly partBytes: number;
  /** A store move's operation ID (decision 049), recorded as `x-amz-meta-beetle-move`. */
  readonly move?: string;
  /** The ETag of this installation's own copy to replace; otherwise nothing may exist under the key. */
  readonly replace?: string;
}
/** Object metadata that ties the bytes to their record, staging identity and installation. */
export function metadata(upload: Pick<Upload, 'client' | 'record' | 'move'>): Record<string, string> {
  const artifact = upload.record.artifact;
  return {
    'x-amz-meta-beetle-sha256': artifact.sha256,
    'x-amz-meta-beetle-token': artifact.token,
    'x-amz-meta-beetle-installation': upload.client.target.installationId,
    'x-amz-meta-beetle-staging': artifact.identity ?? '',
    ...(upload.move === undefined ? {} : { 'x-amz-meta-beetle-move': upload.move }),
  };
}
/** Never over another object; a move replaces only the copy whose ETag it verified. */
function condition(upload: Upload): Record<string, string> {
  return upload.replace === undefined ? { 'if-none-match': '*' } : { 'if-match': upload.replace };
}
async function fill(upload: Upload, view: Buffer, position: number): Promise<void> {
  let filled = 0;
  while (filled < view.byteLength) {
    const bytes = await upload.source.read(position + filled, Math.min(READ_BYTES, view.byteLength - filled));
    view.set(bytes, filled);
    filled += bytes.byteLength;
  }
  upload.attempt.check();
}
function requireSha(upload: Upload, digest: string): void {
  if (digest !== upload.record.artifact.sha256) throw new OutputByteError('integrity');
}
/** Single PUT, never over an existing object; returns the checksum the store must report. */
async function single(upload: Upload): Promise<string> {
  const body = Buffer.alloc(upload.record.artifact.bytes);
  await fill(upload, body, 0);
  const digest = createHash('sha256').update(body).digest();
  requireSha(upload, digest.toString('hex'));
  const checksum = digest.toString('base64');
  try {
    await upload.client.send(
      {
        method: 'PUT',
        key: upload.key,
        headers: { ...metadata(upload), ...condition(upload), 'x-amz-checksum-sha256': checksum },
        body,
        payloadHash: digest.toString('hex'),
        accept: [200],
      },
      upload.attempt,
    );
  } catch (error) {
    // An earlier attempt's lost reply: the HEAD check that follows decides.
    if (!(error instanceof S3Error && error.kind === 'changed')) throw error;
  }
  return checksum;
}
function xmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
async function create(upload: Upload): Promise<string> {
  const reply = await upload.client.send(
    {
      method: 'POST',
      key: upload.key,
      query: { uploads: '' },
      headers: { ...metadata(upload), 'x-amz-checksum-algorithm': 'SHA256' },
      accept: [200],
    },
    upload.attempt,
  );
  const id = /<UploadId>([^<]{1,1024})<\/UploadId>/.exec(reply.body.toString('utf8'))?.[1];
  if (!id) s3Fail('rejected');
  return id;
}
async function part(
  upload: Upload,
  uploadId: string,
  number: number,
  view: Buffer,
): Promise<{ etag: string; digest: Buffer }> {
  const digest = createHash('sha256').update(view).digest();
  const reply = await upload.client.send(
    {
      method: 'PUT',
      key: upload.key,
      query: { partNumber: String(number), uploadId },
      headers: { 'x-amz-checksum-sha256': digest.toString('base64') },
      body: view,
      payloadHash: digest.toString('hex'),
      accept: [200],
    },
    upload.attempt,
  );
  const etag = reply.headers.etag;
  if (typeof etag !== 'string' || !etag || etag.length > 256) s3Fail('rejected');
  return { etag, digest };
}
async function complete(
  upload: Upload,
  uploadId: string,
  parts: readonly { etag: string; digest: Buffer }[],
): Promise<void> {
  const body = Buffer.from(
    '<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
      parts
        .map(
          (item, index) =>
            `<Part><ETag>${xmlText(item.etag)}</ETag><PartNumber>${index + 1}</PartNumber>` +
            `<ChecksumSHA256>${item.digest.toString('base64')}</ChecksumSHA256></Part>`,
        )
        .join('') +
      '</CompleteMultipartUpload>',
  );
  try {
    const reply = await upload.client.send(
      {
        method: 'POST',
        key: upload.key,
        query: { uploadId },
        headers: { 'content-type': 'application/xml' },
        body,
        accept: [200],
      },
      upload.attempt,
    );
    // S3 can answer 200 and still fail the completion in the body.
    if (/<Error>/.test(reply.body.toString('utf8'))) s3Fail('unavailable');
  } catch (error) {
    // NoSuchUpload after a lost reply: an earlier completion may have won; HEAD decides.
    if (!(error instanceof S3Error && error.kind === 'missing')) throw error;
  }
}
async function abort(upload: Upload, uploadId: string): Promise<void> {
  const signal = AbortSignal.timeout(ABORT_MS);
  const started = performance.now();
  const bounded: Attempt = {
    signal,
    check: () => {
      if (signal.aborted) throw new OutputByteError('deadline');
    },
    progress: () => undefined,
    remainingMs: () => Math.max(0, ABORT_MS - (performance.now() - started)),
  };
  try {
    await upload.client.send(
      { method: 'DELETE', key: upload.key, query: { uploadId }, accept: [204, 200, 404] },
      bounded,
    );
  } catch {
    /* Best effort: a bucket lifecycle rule removes what is left (see CONTEXT.md). */
  }
}
/** Multipart with a per-part SHA-256; returns the composite checksum the store must report. */
async function multipart(upload: Upload): Promise<string> {
  const bytes = upload.record.artifact.bytes;
  const size = upload.partBytes;
  const count = Math.ceil(bytes / size);
  if (count > MAX_PARTS) throw new OutputByteError('invalid_input');
  const uploadId = await create(upload);
  try {
    const buffer = Buffer.alloc(size);
    const whole = createHash('sha256');
    const parts: { etag: string; digest: Buffer }[] = [];
    for (let index = 0; index < count; index++) {
      const position = index * size;
      const view = buffer.subarray(0, Math.min(size, bytes - position));
      await fill(upload, view, position);
      whole.update(view);
      parts.push(await part(upload, uploadId, index + 1, view));
    }
    requireSha(upload, whole.digest('hex'));
    await complete(upload, uploadId, parts);
    const composite = createHash('sha256');
    for (const item of parts) composite.update(item.digest);
    return `${composite.digest('base64')}-${count}`;
  } catch (error) {
    await abort(upload, uploadId);
    throw error;
  }
}
/**
 * Uploads verified staged bytes with `x-amz-checksum-sha256`, so the store itself refuses
 * bytes that differ from what was hashed. The whole-file SHA-256 must equal the record's
 * before the object can appear. Memory: one buffer of at most `PART_BYTES` per job.
 */
export function upload(input: Upload): Promise<string> {
  return input.record.artifact.bytes <= input.partBytes ? single(input) : multipart(input);
}
