import { validateApi } from '@beetle/contracts/api';
import type { ApiError } from '@beetle/contracts/api';
import { value } from '../public-api.js';
import { readReadyPublic } from './public.js';
function apiError(parts: readonly Uint8Array[]): ApiError | null {
  try {
    const checked = validateApi('ApiError', JSON.parse(Buffer.concat(parts).toString('utf8')));
    return checked.ok ? checked.value : null;
  } catch {
    return null;
  }
}
/** The validated `ApiError` of a JSON refusal (at most 4 KiB), or null. */
async function refusal(response: Response): Promise<ApiError | null> {
  if (response.headers.get('content-type')?.split(';')[0]?.toLowerCase() !== 'application/json' || !response.body)
    return null;
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (let reads = 0; reads < 64; reads++) {
      const part = await reader.read();
      if (part.done) {
        return apiError(parts);
      }
      bytes += part.value.byteLength;
      if (bytes > 4096) return null;
      parts.push(part.value);
    }
    return null;
  } finally {
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
}
function capacity(status: number, protocol: ApiError | null): protocol is ApiError {
  return status === 503 && protocol?.code === 'capacity_unavailable' && protocol.retryable;
}
/**
 * GET only: respect an explicit validated capacity refusal; never retry auth/conflict or mutations.
 * Any other refusal fails with its status and, when the body is a valid `ApiError`, its code.
 */
export async function readyContent(get: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
  return readReadyPublic(async (signal) => {
    const response = await get(signal);
    if (response.status === 200) return { ok: true as const, value: response };
    const protocol = response.status >= 400 ? await refusal(response) : null;
    if (capacity(response.status, protocol))
      return { ok: false as const, error: { kind: 'protocol' as const, status: 503, protocol } };
    if (response.body && !response.body.locked && !response.bodyUsed) await response.body.cancel();
    return value<never>(
      protocol
        ? { ok: false, error: { kind: 'protocol', status: response.status, protocol } }
        : { ok: false, error: { kind: 'response', status: response.status } },
    );
  });
}
