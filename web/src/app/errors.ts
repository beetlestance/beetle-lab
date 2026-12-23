import { formatBytes, runSize } from '../features/run-results/format.js';
import type { ApiClientFailure, ApiClientResult } from '@beetle/contracts/api';

export class ApiFailure extends Error {
  constructor(readonly failure: ApiClientFailure) {
    super(errorMessage(failure));
  }
}
export function isConnectionFailure(error: unknown): boolean {
  return error instanceof ApiFailure && (error.failure.kind === 'transport' || error.failure.kind === 'timeout');
}

export async function readResult<T>(result: Promise<ApiClientResult<T>>): Promise<T> {
  const reply = await result;
  if (!reply.ok) throw new ApiFailure(reply.error);
  return reply.value;
}
export function unknownOutcome(failure: ApiClientFailure) {
  const status = failure.status ?? 0;
  // A structured server error can follow a committed write; retryable is not a receipt.
  // The upgrade pause and a storage stall refuse before the request body is read, so nothing was written.
  if (failure.protocol?.code === 'upgrade_pending' || failure.protocol?.code === 'storage_stalled') return false;
  if (failure.kind === 'protocol') return status >= 500 && status < 600;
  return ['transport', 'timeout', 'cancelled', 'response'].includes(failure.kind);
}
export function errorMessage(failure: ApiClientFailure): string {
  if (failure.protocol?.code === 'upgrade_pending')
    return 'Beetle is paused for an upgrade, so nothing was changed. Try again once the upgrade is activated, rolled back or cancelled.';
  if (failure.protocol?.code === 'storage_stalled')
    return 'Storage is stalled, so nothing was started. New runs, exports and uploads start again on their own once storage recovers.';
  const room = failure.protocol?.outputRoom;
  if (room)
    return `${failure.protocol!.message}. This run needs ${formatBytes(room.neededBytes)} of output space and ${formatBytes(room.allowedBytes)} is allowed. Record less, or raise the output limit.`;
  const largest = failure.protocol?.largestRun;
  if (largest)
    return `${failure.protocol!.message}. The largest has ${runSize(largest)}. Start a new run from the suite, which is sized to fit, or connect or relabel a larger agent.`;
  if (failure.protocol) return failure.protocol.message;
  const messages = {
    request: 'Check the entered values and try again.',
    response: 'The service returned an unreadable response.',
    transport: 'The service is unavailable. Check that the backend is running.',
    timeout: 'The service did not respond in time.',
    cancelled: 'The request was interrupted.',
    protocol: 'The service could not complete the request.',
  };
  return messages[failure.kind];
}
