import { megabytesDown, megabytesUp } from '@beetle/contracts/run-plan';
import { runSize } from '../features/run-results/format.js';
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
/** Why a run cannot start in an environment: the reply names every field. */
function problemText(message: string, problems: readonly { message: string }[]): string {
  return `${message}. ${problems.map((item) => item.message.replace(/\.$/, '')).join('. ')}.`;
}
/** Refusals whose own wording says too little about what happened. */
const paused: Partial<Record<string, string>> = {
  upgrade_pending:
    'Beetle is paused for an upgrade, so nothing was changed. Try again once the upgrade is activated, rolled back or cancelled.',
  storage_stalled:
    'Storage is stalled, so nothing was started. New runs, exports and uploads start again on their own once storage recovers.',
};
/** A refusal in the server's words, with the figures or fields it names. */
function protocolText(protocol: NonNullable<ApiClientFailure['protocol']>): string {
  const { message, outputRoom: room, largestRun: largest, problems } = protocol;
  if (room)
    return `${message}. This run needs ${megabytesUp(room.neededBytes)} of output space and ${megabytesDown(room.allowedBytes)} is allowed. Record less, or raise the output limit.`;
  if (largest)
    return `${message}. The largest has ${runSize(largest)}. Start a new run from the suite, which is sized to fit, or connect or relabel a larger agent.`;
  return problems?.length ? problemText(message, problems) : message;
}
export function errorMessage(failure: ApiClientFailure): string {
  const known = paused[failure.protocol?.code ?? ''];
  if (known) return known;
  if (failure.protocol) return protocolText(failure.protocol);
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
