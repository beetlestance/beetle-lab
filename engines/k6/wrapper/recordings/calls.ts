import type { RecordingReason } from '@beetle/contracts/recordings';

export type Reply = { readonly ok: true; readonly body: Uint8Array } | { ok: false; reason: RecordingReason };
export interface Call {
  readonly url: URL;
  readonly body?: object;
  readonly timeoutMs: number;
  /** Zero discards the reply body; the status alone answers. */
  readonly maximumBytes: number;
  readonly signal: AbortSignal;
  readonly fetch?: typeof globalThis.fetch;
}

/** Appends to the target's path; a scheme-looking segment cannot change the origin. */
export function recordingUrl(target: string, path: string, action: 'start' | 'stop'): URL | null {
  const base = new URL(`${target.replace(/\/$/, '')}/`);
  const url = new URL(`${base.href}${path.replace(/^\//, '').replace(/\/$/, '')}/${action}`);
  return url.origin === base.origin && !url.username && !url.password ? url : null;
}

function statusReason(status: number): RecordingReason {
  if (status === 404 || status === 405 || status === 501) return 'not_offered';
  return status === 409 ? 'busy' : 'refused';
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The recording is advisory: a body that will not cancel ends with its request.
  }
}

/** The whole body or none of it: over the limit is reported, never cut short. */
async function bounded(response: Response, maximumBytes: number): Promise<Reply> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) return { ok: false, reason: 'empty' };
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > maximumBytes) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, reason: 'too_large' };
    }
    chunks.push(chunk.value);
  }
  return size ? { ok: true, body: Buffer.concat(chunks, size) } : { ok: false, reason: 'empty' };
}

/** One POST with its own time limit. It never throws: a recording cannot change the run. */
export async function post(call: Call): Promise<Reply> {
  const timeout = AbortSignal.timeout(Math.max(1, Math.floor(call.timeoutMs)));
  try {
    const response = await (call.fetch ?? globalThis.fetch)(call.url, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.any([call.signal, timeout]),
      ...(call.body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(call.body) } : {}),
    });
    if (!response.ok) {
      await cancelBody(response);
      return { ok: false, reason: statusReason(response.status) };
    }
    if (call.maximumBytes > 0) return await bounded(response, call.maximumBytes);
    await cancelBody(response);
    return { ok: true, body: new Uint8Array() };
  } catch {
    if (call.signal.aborted) return { ok: false, reason: 'cancelled' };
    return { ok: false, reason: timeout.aborted ? 'timeout' : 'unreachable' };
  }
}
