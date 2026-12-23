/**
 * The bundled form of the source transfer: one gzip stream that carries ranges of several declared
 * artifacts. Each entry is its header line followed by exactly `length` bytes, in request order.
 * The receiver chose the entries, so it knows every header in advance and compares it byte for byte.
 */
import { validatePrimitive } from '../validate.js';
import { capture, checked, fields, freeze, requireInput } from './capture.js';
import { integer, sha } from './shape.js';
import type { Owned } from './types.js';

/** Raw artifact bytes one bundle may ask for, so a large result resumes a few MB at a time. */
export const SOURCE_BUNDLE_BYTES = 4_194_304;
export const SOURCE_BUNDLE_ENTRIES = 64;
export const SOURCE_BUNDLE_REQUEST_BYTES = 16_384;
/** Compressed reply: incompressible bytes plus headers and gzip framing stay under this. */
export const SOURCE_BUNDLE_WIRE_BYTES = SOURCE_BUNDLE_BYTES + 65_536;

export interface SourceBundleEntry {
  readonly artifactId: string;
  readonly offset: number;
  readonly length: number;
}
export interface SourceBundleRequest {
  readonly version: 1;
  readonly manifestDigest: string;
  readonly sourceDigest: string;
  readonly entries: readonly SourceBundleEntry[];
}

export function sourceBundleHeader(entry: SourceBundleEntry): string {
  return `${entry.artifactId} ${entry.offset} ${entry.length}\n`;
}

function bundleEntry(input: unknown): SourceBundleEntry {
  const value = fields(input, 'artifactId,offset,length');
  requireInput(typeof value.artifactId === 'string' && value.artifactId.length === 36);
  requireInput(validatePrimitive('uuid', value.artifactId).ok);
  integer(value.offset);
  integer(value.length, SOURCE_BUNDLE_BYTES, 1);
  return { artifactId: value.artifactId, offset: value.offset, length: value.length };
}

/** Bounded capture: one to 64 distinct artifacts and at most `SOURCE_BUNDLE_BYTES` in total. */
export function captureSourceBundleRequest(input: unknown): Owned<SourceBundleRequest> {
  return checked(() => {
    const value = fields(capture(input, SOURCE_BUNDLE_REQUEST_BYTES), 'version,manifestDigest,sourceDigest,entries');
    requireInput(value.version === 1 && Array.isArray(value.entries));
    requireInput(value.entries.length >= 1 && value.entries.length <= SOURCE_BUNDLE_ENTRIES);
    sha(value.manifestDigest);
    sha(value.sourceDigest);
    const entries = (value.entries as unknown[]).map(bundleEntry);
    requireInput(new Set(entries.map((entry) => entry.artifactId.toLowerCase())).size === entries.length);
    requireInput(entries.reduce((total, entry) => total + entry.length, 0) <= SOURCE_BUNDLE_BYTES);
    return freeze<SourceBundleRequest>({
      version: 1,
      manifestDigest: value.manifestDigest,
      sourceDigest: value.sourceDigest,
      entries,
    });
  });
}
