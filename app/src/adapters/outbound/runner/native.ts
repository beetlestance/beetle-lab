import { lookup } from 'node:dns/promises';
import { request } from 'node:http';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { isIP } from 'node:net';
import type { Socket } from 'node:net';
import { receiveBytes, receiveJson } from './response.js';
import type { ByteSink } from './response.js';
import { endSpan, startAgentCallSpan } from '@beetle/contracts/otel-export';

interface Address {
  address: string;
  family: number;
}
/** Feature-local seam for controlled original DNS and native close tests. */
export interface NativeIo {
  lookup(hostname: string): Promise<readonly Address[]>;
  request(options: RequestOptions): ClientRequest;
}
export const nativeIo: NativeIo = {
  lookup: (hostname) => lookup(hostname, { all: true, verbatim: true }),
  request: (options) => request(options),
};
export interface NativeInput {
  readonly origin: URL;
  readonly path: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Bytes are sent as `application/octet-stream`, text as JSON. */
  readonly body: string | Uint8Array | undefined;
  readonly signal: AbortSignal;
  readonly responseBytes: number;
  /** Takes a 200 `application/octet-stream` reply as it arrives; any other reply stays JSON. */
  readonly sink?: ByteSink;
}
export type NativeResult =
  { ok: true; status: number; value: unknown; liveFreshForMs?: string } | { ok: false; kind: 'transport' | 'response' };

function pinnedOptions(input: NativeInput, address: Address): RequestOptions {
  return {
    protocol: 'http:',
    hostname: address.address,
    family: address.family,
    port: input.origin.port || 80,
    path: input.path,
    method: input.method,
    agent: false,
    maxHeaderSize: 16_384,
    insecureHTTPParser: false,
    headers: {
      ...input.headers,
      host: input.origin.host,
      connection: 'close',
      'content-type': input.body instanceof Uint8Array ? 'application/octet-stream' : 'application/json',
      'accept-encoding': 'identity',
      ...(input.body === undefined ? {} : { 'content-length': Buffer.byteLength(input.body).toString() }),
    },
  };
}

/**
 * No address fallback: even a lost reply to a mutation is never retried. While trace export is on
 * (decision 054) the call is one client span named by its route template, and its `traceparent`
 * header lets the agent's span join the trace; with export off nothing is added.
 */
export async function nativeCall(input: NativeInput, io: NativeIo): Promise<NativeResult> {
  const span = startAgentCallSpan(input.method, input.path);
  if (!span) return untracedCall(input, io);
  const traced = span.traceparent ? { ...input, headers: { ...input.headers, traceparent: span.traceparent } } : input;
  let result: NativeResult | undefined;
  try {
    result = await untracedCall(traced, io);
    return result;
  } finally {
    endSpan(span, result?.ok ? { statusCode: result.status } : { error: result?.kind ?? 'transport' });
  }
}
async function untracedCall(input: NativeInput, io: NativeIo): Promise<NativeResult> {
  if (input.signal.aborted) return { ok: false, kind: 'transport' };
  let addresses: readonly Address[];
  try {
    addresses = await io.lookup(input.origin.hostname.replace(/^\[|\]$/g, ''));
  } catch {
    return { ok: false, kind: 'transport' };
  }
  if (input.signal.aborted || addresses.length < 1 || addresses.length > 8) return { ok: false, kind: 'transport' };
  if (!addresses.every((value) => isIP(value.address) === value.family && [4, 6].includes(value.family))) {
    return { ok: false, kind: 'transport' };
  }
  return ownSocket(input, io, addresses[0]!);
}

interface SocketOwner {
  request: ClientRequest;
  socket: Socket | undefined;
  response: IncomingMessage | undefined;
  requestClosed: boolean;
  socketClosed: boolean;
  responseClosed: boolean;
  result: NativeResult;
}

function ownSocket(input: NativeInput, io: NativeIo, address: Address): Promise<NativeResult> {
  return new Promise((resolve) => {
    let req: ClientRequest;
    try {
      req = io.request(pinnedOptions(input, address));
    } catch {
      resolve({ ok: false, kind: 'transport' });
      return;
    }
    const owner: SocketOwner = {
      request: req,
      socket: undefined,
      response: undefined,
      requestClosed: false,
      socketClosed: true,
      responseClosed: true,
      result: { ok: false, kind: 'transport' },
    };
    const finish = () => {
      if (!owner.requestClosed || !owner.socketClosed || !owner.responseClosed) return;
      input.signal.removeEventListener('abort', stop);
      resolve(owner.result);
    };
    const stop = () => {
      owner.response?.destroy();
      req.destroy();
      owner.socket?.destroy();
    };
    const fail = () => {
      if (!owner.result.ok) owner.result = { ok: false, kind: owner.response ? 'response' : 'transport' };
      stop();
    };
    req.once('socket', (socket) => {
      owner.socket = socket;
      owner.socketClosed = socket.closed;
      socket.once('close', () => {
        owner.socketClosed = true;
        finish();
      });
      if (input.signal.aborted) stop();
    });
    req.once('response', (response) => ownResponse(owner, response, { finish, fail, stop }, input));
    req.once('close', () => {
      owner.requestClosed = true;
      finish();
    });
    req.on('error', fail);
    req.on('information', fail);
    input.signal.addEventListener('abort', stop, { once: true });
    if (input.signal.aborted) stop();
    else {
      try {
        req.end(input.body);
      } catch {
        fail();
      }
    }
  });
}

function ownResponse(
  owner: SocketOwner,
  response: IncomingMessage,
  callbacks: { finish(): void; fail(): void; stop(): void },
  input: NativeInput,
): void {
  owner.response = response;
  owner.responseClosed = false;
  owner.result = { ok: false, kind: 'response' };
  response.once('close', () => {
    owner.responseClosed = true;
    callbacks.finish();
  });
  response.on('error', callbacks.fail);
  response.once('aborted', callbacks.fail);
  const complete = (value: unknown) => {
    const freshForMs = response.headers['x-beetle-live-fresh-for-ms'];
    owner.result = {
      ok: true,
      status: response.statusCode ?? 0,
      value,
      ...(typeof freshForMs === 'string' ? { liveFreshForMs: freshForMs } : {}),
    };
    callbacks.stop();
  };
  const octets = response.headers['content-type'] === 'application/octet-stream';
  if (input.sink && response.statusCode === 200 && octets)
    receiveBytes(response, input.responseBytes, input.sink, complete, callbacks.fail);
  else receiveJson(response, input.responseBytes, complete, callbacks.fail);
}
