import { createHash } from 'node:crypto';
import { encodeCanonicalJson } from '@beetle/contracts';
import { isExportOutput } from '../../../domain/output-owner/index.js';
import type { OutputBinding } from '../../../domain/output-owner/index.js';
import type { OutputFileRecord } from '../../../ports/output-bytes.js';
import type { S3Target } from './config.js';
import type { ObjectHead } from './client.js';

function store(target: S3Target) {
  return {
    endpoint: target.endpoint,
    bucket: target.bucket,
    prefix: target.prefix,
    installationId: target.installationId,
  };
}
/**
 * Published identity of an S3 object, domain `beetle.output.published.s3.v1` (exports:
 * `beetle.export.output.published.s3.v1`). It binds the immutable metadata, the store, the
 * key and the object's ETag, length and stored checksum, so a replaced or rewritten object
 * no longer matches. A 64-hex digest like the local identity: it fits the same slot guards.
 */
export function publishedIdentity(
  record: OutputFileRecord<OutputBinding>,
  target: S3Target,
  key: string,
  head: ObjectHead,
): string {
  const artifact = record.artifact;
  const value = {
    binding: record.binding,
    artifact: {
      ordinal: artifact.ordinal,
      artifactId: artifact.artifactId,
      token: artifact.token,
      bytes: artifact.bytes,
      sha256: artifact.sha256,
    },
    store: store(target),
    object: { key, bytes: head.bytes, etag: head.etag, checksum: head.checksum },
  };
  const owner = isExportOutput(record.binding) ? 'beetle.export.output' : 'beetle.output';
  return createHash('sha256')
    .update(`${owner}.published.s3.v1\0`)
    .update(encodeCanonicalJson(value, 8192))
    .digest('hex');
}
/** Deletion namespace of one bound store; stable across restarts and credential changes. */
export function deletionNamespace(target: S3Target): string {
  return createHash('sha256')
    .update('beetle.output.deletion.namespace.s3.v1\0')
    .update(encodeCanonicalJson(store(target), 8192))
    .digest('hex');
}
