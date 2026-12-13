import { OutputByteError } from '../../../ports/output-bytes.js';
import type { OutputByteErrorCode } from '../../../ports/output-bytes.js';
import { ConsumerError, TransportError } from './transport.js';

/**
 * Fixed S3 failure categories. `unavailable` is the retryable class (transport, timeout,
 * 5xx, throttling); `missing` and `changed` are object facts the caller interprets;
 * `integrity` is a checksum, size or metadata mismatch. Messages never carry a key, a
 * header value or a credential.
 */
export type S3Failure =
  'unavailable' | 'denied' | 'expired' | 'rejected' | 'credentials' | 'missing' | 'changed' | 'integrity';
export class S3Error extends Error {
  constructor(readonly kind: S3Failure) {
    super(`Object store operation failed: ${kind}`);
    this.name = 'S3Error';
  }
}
/** The bounds of one admitted job, as the S3 client needs them (a `RemoteJob` satisfies it). */
export interface Attempt {
  readonly signal: AbortSignal;
  check(): void;
  progress(): void;
  remainingMs(): number;
}
export function s3Fail(kind: S3Failure): never {
  throw new S3Error(kind);
}
const CODES: Record<S3Failure, OutputByteErrorCode> = {
  unavailable: 'unavailable',
  denied: 'unavailable',
  expired: 'unavailable',
  rejected: 'unavailable',
  credentials: 'unavailable',
  missing: 'custody_missing',
  changed: 'integrity',
  integrity: 'integrity',
};
/**
 * Decision 044: an unreachable or refusing store is `unavailable`: nothing was decided, the
 * caller keeps the work pending, and HTTP answers the retryable 503 `storage_unavailable`. A
 * checksum, size or identity mismatch, or an object replaced under a read, is `integrity`. An
 * abort reports why the job stopped; anything unrecognised stays `io`.
 */
export function byteError(error: unknown, attempt?: Attempt): OutputByteError {
  if (error instanceof OutputByteError) return error;
  if (error instanceof ConsumerError) return byteError(error.reason, attempt);
  if (error instanceof S3Error) return new OutputByteError(CODES[error.kind]);
  if (error instanceof TransportError && error.kind === 'aborted') {
    try {
      attempt?.check();
    } catch (reason) {
      return byteError(reason);
    }
    return new OutputByteError('cancelled');
  }
  if (error instanceof TransportError) return new OutputByteError('unavailable');
  return new OutputByteError('io');
}
