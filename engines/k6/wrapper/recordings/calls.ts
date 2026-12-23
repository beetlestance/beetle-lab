import type { RecordingReason } from '@beetle/contracts/recordings';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { createGzip } from 'node:zlib';

export type Reply = { readonly ok: true; readonly body: Uint8Array } | { ok: false; reason: RecordingReason };
export interface Call {
  readonly url: URL;
  readonly body?: object;
  readonly timeoutMs: number;
  /** Zero discards the reply body; the status alone answers. */
  readonly maximumBytes: number;
  /** Gzip the body as it arrives; `maximumBytes` then bounds the compressed bytes. */
  readonly compress?: boolean;
  readonly signal: AbortSignal;
  readonly fetch?: typeof globalThis.fetch;
}

/** Appends to the target's path; a scheme-looking segment cannot change the origin. */
export function recordingUrl(target: string, path: string, action?: 'start' | 'stop'): URL | null {
  const base = new URL(`${target.replace(/\/$/, '')}/`);
  const joined = `${base.href}${path.replace(/^\//, '').replace(/\/$/, '')}`;
  const url = new URL(action ? `${joined}/${action}` : joined);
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

/** More than this is not read, however well it compresses. */
export const SNAPSHOT_READ_BYTES = 1024 * 1_048_576;
class TooLarge extends Error {}

/** A snapshot is several times what is kept, so only its compressed form is ever held. */
async function compressed(response: Response, maximumBytes: number): Promise<Reply> {
  if (!response.body) return { ok: false, reason: 'empty' };
  const chunks: Buffer[] = [];
  let read = 0;
  let kept = 0;
  const counted = async function* (source: AsyncIterable<Uint8Array>) {
    for await (const chunk of source) {
      read += chunk.byteLength;
      if (read > SNAPSHOT_READ_BYTES) throw new TooLarge();
      yield chunk;
    }
  };
  const keep = new Writable({
    write(chunk: Buffer, _encoding, done) {
      kept += chunk.byteLength;
      if (kept > maximumBytes) return done(new TooLarge());
      chunks.push(chunk);
      done();
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body as ReadableStream<Uint8Array>), counted, createGzip(), keep);
  } catch (error) {
    if (error instanceof TooLarge) return { ok: false, reason: 'too_large' };
    throw error;
  }
  return read ? { ok: true, body: Buffer.concat(chunks, kept) } : { ok: false, reason: 'empty' };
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
    if (call.compress) return await compressed(response, call.maximumBytes);
    if (call.maximumBytes > 0) return await bounded(response, call.maximumBytes);
    await cancelBody(response);
    return { ok: true, body: new Uint8Array() };
  } catch {
    if (call.signal.aborted) return { ok: false, reason: 'cancelled' };
    return { ok: false, reason: timeout.aborted ? 'timeout' : 'unreachable' };
  }
}
