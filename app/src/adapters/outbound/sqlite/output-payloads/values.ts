import { encodeCanonicalJson, validate } from '@beetle/contracts';
import type { AttemptSnapshot, EngineResult } from '@beetle/contracts';
import { verifyOutputManifest } from '@beetle/contracts/output-source';
import { sha256 } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { storedJson } from '../stored-values.js';
export const HEADER_BYTES = 2048;
export const RESULT_BYTES = 65_536;
export const MANIFEST_BYTES = 73_728;
export function requirePayload(condition: unknown): asserts condition {
  if (!condition) throw new StorageError('unavailable');
}
export function splitSnapshot(snapshot: AttemptSnapshot) {
  const { result, ...header } = snapshot;
  // The agent wrote these: one over its bound refuses that observation.
  try {
    return {
      header: encodeCanonicalJson(header, HEADER_BYTES),
      result: result === undefined ? null : encodeCanonicalJson(result, RESULT_BYTES),
    };
  } catch {
    throw new StorageError('invalid_input');
  }
}
export function payloadResult(kind: unknown, json: unknown): EngineResult {
  requirePayload(typeof json === 'string');
  requirePayload(kind === 'result' || kind === 'manifest');
  const value = storedJson(json);
  const result = validate('EngineResult', kind === 'manifest' ? storedManifestResult(value) : value);
  requirePayload(result.ok);
  return result.value;
}
/** A stored manifest that no longer verifies is storage corruption, not a caller's rule error. */
function storedManifestResult(value: unknown): unknown {
  try {
    return verifyOutputManifest(value, sha256).result;
  } catch {
    throw new StorageError('unavailable');
  }
}
