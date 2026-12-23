import { constants, createGunzip } from 'node:zlib';
import type { Gunzip } from 'node:zlib';
import type { ClientResult } from '@beetle/contracts';
import { encodeJson } from '@beetle/contracts';
import {
  captureSourceBundleRequest,
  SOURCE_BUNDLE_REQUEST_BYTES,
  SOURCE_BUNDLE_WIRE_BYTES,
} from '@beetle/contracts/output-source';
import type { SourceBundleRequest } from '@beetle/contracts/output-source';
import type { RunnerAttemptIdentity } from '../../../ports/runner.js';
import { scopeHeaders } from './identity.js';
import { nativeCall } from './native.js';
import type { NativeResult } from './native.js';
import { errorReply } from './source-replies.js';
import type { Connection } from './transport.js';

type Reply = ClientResult<'received' | 'unsupported'>;
interface Exchange {
  request: SourceBundleRequest;
  receive: (bytes: AsyncIterable<Uint8Array>) => Promise<void>;
}

/** An agent without the bundle route answers it as any unknown path. */
function unknownRoute(response: Extract<NativeResult, { ok: true }>): boolean {
  const value = response.value as { reason?: unknown } | null;
  return response.status === 404 && value?.reason === 'invalid_protocol';
}
function reply(response: NativeResult, identity: RunnerAttemptIdentity): Reply {
  if (!response.ok) return { ok: false, error: { kind: response.kind } };
  if (response.status === 200) return { ok: true, value: 'received' };
  if (unknownRoute(response)) return { ok: true, value: 'unsupported' };
  return errorReply(response, identity);
}
function body(input: SourceBundleRequest): string | undefined {
  try {
    const text = encodeJson(input, SOURCE_BUNDLE_REQUEST_BYTES);
    captureSourceBundleRequest(JSON.parse(text) as unknown);
    return text;
  } catch {
    return undefined;
  }
}

/**
 * Copies arriving fragments into one buffer and hands `gunzip` what has gathered whenever it wants
 * more, so memory does not grow with the number of fragments a sender chooses.
 */
function feed(gunzip: Gunzip) {
  const wire = Buffer.allocUnsafe(SOURCE_BUNDLE_WIRE_BYTES);
  let size = 0;
  let sent = 0;
  let waiting = false;
  let ended = false;
  const resume = (): void => {
    waiting = false;
    pump();
  };
  const pump = (): void => {
    if (waiting || gunzip.destroyed || gunzip.writableEnded) return;
    if (sent < size) {
      const part = wire.subarray(sent, size);
      sent = size;
      if (!gunzip.write(part)) {
        waiting = true;
        gunzip.once('drain', resume);
        return;
      }
    }
    if (ended) gunzip.end();
  };
  return {
    /** The native receiver has already refused anything past the wire limit. */
    write: (chunk: Buffer): void => {
      wire.set(chunk, size);
      size += chunk.byteLength;
      pump();
    },
    end: (): void => {
      ended = true;
      pump();
    },
  };
}

/**
 * The compressed reply is read as fast as it arrives and is bounded by the wire limit. It is
 * decompressed only as `receive` takes it, so a hostile stream cannot grow memory. A cut connection
 * ends the stream early instead of failing it, so what arrived can still be kept.
 */
export function sourceBundle(
  connection: Connection,
  identity: RunnerAttemptIdentity,
  exchange: Exchange,
  signal?: AbortSignal,
): Promise<Reply> {
  return connection.credits.run('bundle', signal, async (original) => {
    const text = body(exchange.request);
    if (identity.generation !== 1 || text === undefined) return { ok: false, error: { kind: 'request' } };
    const gunzip: Gunzip = createGunzip({ finishFlush: constants.Z_SYNC_FLUSH });
    // The reader reports a corrupt stream; this only keeps a late error from going unhandled.
    gunzip.on('error', () => {});
    const incoming = feed(gunzip);
    const stopped = new AbortController();
    const consumed = exchange.receive(gunzip).catch(() => stopped.abort());
    let response: NativeResult;
    try {
      response = await nativeCall(
        {
          origin: connection.origin,
          method: 'POST',
          path: `/runner/v1/attempts/${encodeURIComponent(identity.attemptId)}/source/bundle`,
          headers: { authorization: `Bearer ${connection.token}`, ...scopeHeaders(identity) },
          body: text,
          signal: AbortSignal.any([original.signal, stopped.signal]),
          responseBytes: SOURCE_BUNDLE_WIRE_BYTES,
          sink: incoming,
        },
        connection.io,
      );
    } finally {
      incoming.end();
      await consumed;
      gunzip.destroy();
    }
    return reply(response, identity);
  });
}
