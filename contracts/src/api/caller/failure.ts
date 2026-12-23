import type { ApiError } from '../generated/types.js';
import type { ApiClientResult } from '../client/types.js';

/** A call that did not succeed, in the API's own words where it answered. */
export interface LabFailure {
  readonly kind: 'request' | 'response' | 'transport' | 'cancelled' | 'timeout' | 'protocol';
  readonly status?: number | undefined;
  readonly error?: ApiError | undefined;
  /** For a request the contract refuses before it is sent: where it is wrong. */
  readonly issues?: unknown;
}
export class LabCallError extends Error {
  constructor(readonly failure: LabFailure) {
    super(failure.error?.message ?? `Beetle Lab call failed: ${failure.kind}`);
    this.name = 'LabCallError';
  }
}
/** The reply of a successful call; anything else throws what the API said. */
export async function value<T>(pending: Promise<ApiClientResult<T>>): Promise<T> {
  const result = await pending;
  if (result.ok) return result.value;
  const { kind, status, protocol, issues } = result.error;
  throw new LabCallError({ kind, status, error: protocol, issues });
}
