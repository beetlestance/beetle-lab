import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage, RequestOptions } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';

/** Largest slice handed to a streaming consumer; the same bound as an output chunk. */
export const STREAM_SLICE_BYTES = 65_536;
export const MAX_HEADER_BYTES = 16_384;
/** Feature-local seam: the fake S3 tests use the real one against a loopback server. */
export interface HttpIo {
  request(options: RequestOptions & { protocol: 'http:' | 'https:' }): ClientRequest;
  close(): void;
}
/** Bounded keep-alive pools: at most four sockets per store, two kept idle. */
export function nativeIo(): HttpIo {
  const options = { keepAlive: true, maxSockets: 4, maxFreeSockets: 2, timeout: 30_000 };
  const http = new HttpAgent(options);
  const https = new HttpsAgent(options);
  return {
    request: (input) =>
      input.protocol === 'https:' ? httpsRequest({ ...input, agent: https }) : httpRequest({ ...input, agent: http }),
    close: () => {
      http.destroy();
      https.destroy();
    },
  };
}
export type TransportKind = 'network' | 'timeout' | 'aborted' | 'oversize';
/** Fixed transport categories; the native error and any header value stay private. */
export class TransportError extends Error {
  constructor(readonly kind: TransportKind) {
    super('Object store transport failed');
    this.name = 'TransportError';
  }
}
/** The streaming consumer refused a slice: its own error, never retried as transport. */
export class ConsumerError extends Error {
  constructor(readonly reason: unknown) {
    super('Object store consumer failed');
    this.name = 'ConsumerError';
  }
}
export interface Exchange {
  readonly protocol: 'http:' | 'https:';
  readonly hostname: string;
  readonly port: number;
  readonly method: string;
  /** Encoded path with its query string. */
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  readonly signal: AbortSignal;
  /** Bound on silence: until the response starts, and between body chunks. */
  readonly timeoutMs: number;
  /** Body bytes accepted; more is `oversize`. */
  readonly maxBytes: number;
  /** Streams the body in slices of at most 65536 bytes instead of collecting it. */
  readonly onChunk?: (bytes: Uint8Array) => Promise<void>;
  /** Streams only these responses; any other status collects its (error) body instead. */
  readonly streamWhen?: (status: number) => boolean;
}
export interface Reply {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  /** Collected body; empty when streamed. */
  readonly body: Buffer;
  /** Body bytes received, collected or streamed. */
  readonly received: number;
}
function options(input: Exchange): RequestOptions & { protocol: 'http:' | 'https:' } {
  const headers: Record<string, string> = { ...input.headers, 'accept-encoding': 'identity' };
  if (input.body !== undefined) headers['content-length'] = String(input.body.byteLength);
  return {
    protocol: input.protocol,
    hostname: input.hostname.replace(/^\[|\]$/g, ''),
    port: input.port,
    method: input.method,
    path: input.path,
    headers,
    maxHeaderSize: MAX_HEADER_BYTES,
    insecureHTTPParser: false,
  };
}
function declaredLength(response: IncomingMessage): number | undefined {
  const value = response.headers['content-length'];
  return value !== undefined && /^\d{1,15}$/.test(value) ? Number(value) : undefined;
}
async function deliver(consume: Exchange['onChunk'] | undefined, chunk: Buffer, parts: Buffer[]): Promise<void> {
  if (!consume) {
    parts.push(chunk);
    return;
  }
  for (let offset = 0; offset < chunk.byteLength; offset += STREAM_SLICE_BYTES) {
    try {
      await consume(chunk.subarray(offset, offset + STREAM_SLICE_BYTES));
    } catch (error) {
      throw new ConsumerError(error);
    }
  }
}
/**
 * One HTTP exchange with every resource bounded: headers at 16 KiB, the body at `maxBytes`,
 * silence at `timeoutMs`. No redirect, retry, proxy or decompression. Any failure destroys
 * the request and rejects with a fixed `TransportError`; a status is never an error here.
 */
export function exchange(io: HttpIo, input: Exchange): Promise<Reply> {
  return new Promise<Reply>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let request: ClientRequest | undefined;
    const stop = () => {
      clearTimeout(timer);
      input.signal.removeEventListener('abort', aborted);
    };
    const fail = (kind: TransportKind, error: Error = new TransportError(kind)) => {
      if (settled) return;
      settled = true;
      stop();
      request?.destroy();
      reject(error);
    };
    const aborted = () => fail('aborted');
    const pause = () => clearTimeout(timer);
    const arm = () => {
      clearTimeout(timer);
      if (!settled) timer = setTimeout(() => fail('timeout'), input.timeoutMs);
    };
    if (input.signal.aborted) return fail('aborted');
    input.signal.addEventListener('abort', aborted, { once: true });
    try {
      request = io.request(options(input));
    } catch {
      return fail('network');
    }
    request.on('error', () => fail('network'));
    request.once('response', (response) => {
      arm();
      receive(input, response, { arm, pause }).then(
        (reply) => {
          if (settled) return;
          settled = true;
          stop();
          resolve(reply);
        },
        (error: unknown) => {
          if (error instanceof ConsumerError) fail('network', error);
          else fail(error instanceof TransportError ? error.kind : 'network');
        },
      );
    });
    arm();
    const body = input.body;
    request.end(body === undefined ? undefined : Buffer.from(body.buffer, body.byteOffset, body.byteLength));
  });
}
async function receive(
  input: Exchange,
  response: IncomingMessage,
  timer: { arm(): void; pause(): void },
): Promise<Reply> {
  // A HEAD reply declares the object's length but carries no body.
  const declared = input.method === 'HEAD' ? undefined : declaredLength(response);
  if (declared !== undefined && declared > input.maxBytes) throw new TransportError('oversize');
  const parts: Buffer[] = [];
  const status = response.statusCode ?? 0;
  const consume = input.streamWhen && !input.streamWhen(status) ? undefined : input.onChunk;
  let received = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    received += chunk.byteLength;
    if (received > input.maxBytes) throw new TransportError('oversize');
    timer.pause();
    await deliver(consume, chunk, parts);
    timer.arm();
  }
  if (!response.complete) throw new TransportError('network');
  return { status, headers: response.headers, body: Buffer.concat(parts), received };
}
