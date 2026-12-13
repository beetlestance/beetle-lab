import { createHash } from 'node:crypto';
import { encodeCanonicalJson } from '@beetle/contracts';
import type { S3Target } from './config.js';
import { markerKey } from './config.js';
import type { S3Client } from './client.js';
import { S3Error, s3Fail } from './errors.js';
import type { Attempt } from './errors.js';

export const MARKER_FORMAT = 'beetle.installation.marker.v1';
const MARKER_BYTES = 1024;
/** `present`: this installation's marker; `absent`: none; `mismatch`: another installation's or unreadable. */
export type MarkerState = 'present' | 'absent' | 'mismatch';

export function markerBody(target: S3Target): Buffer {
  return Buffer.from(
    `${encodeCanonicalJson({ format: MARKER_FORMAT, installationId: target.installationId }, MARKER_BYTES)}\n`,
  );
}
function state(target: S3Target, body: Buffer | undefined): MarkerState {
  if (body === undefined) return 'absent';
  return body.equals(markerBody(target)) ? 'present' : 'mismatch';
}
/** Reads the marker object under the prefix (at most 1 KiB). */
export async function readMarker(client: S3Client, attempt: Attempt): Promise<MarkerState> {
  try {
    return state(client.target, await client.getSmall(markerKey(client.target), MARKER_BYTES, attempt));
  } catch (error) {
    // A larger object under the marker's name is not this installation's marker.
    if (error instanceof Error && 'kind' in error && error.kind === 'oversize') return 'mismatch';
    throw error;
  }
}
/**
 * Writes the marker once (`If-None-Match: *`); an existing marker is read back and must be
 * this installation's. Returns whether this call created it.
 */
export async function writeMarker(client: S3Client, attempt: Attempt): Promise<'created' | 'present'> {
  const body = markerBody(client.target);
  const sha256 = createHash('sha256').update(body).digest();
  try {
    await client.send(
      {
        method: 'PUT',
        key: markerKey(client.target),
        headers: {
          'content-type': 'application/json',
          'if-none-match': '*',
          'x-amz-checksum-sha256': sha256.toString('base64'),
        },
        body,
        payloadHash: sha256.toString('hex'),
        accept: [200],
      },
      attempt,
    );
    return 'created';
  } catch (error) {
    if (!(error instanceof S3Error && error.kind === 'changed')) throw error;
  }
  const found = await readMarker(client, attempt);
  if (found !== 'present') s3Fail(found === 'absent' ? 'unavailable' : 'integrity');
  return 'present';
}
