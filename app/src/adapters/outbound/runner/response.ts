import type { IncomingMessage } from 'node:http';

function countHeaders(response: IncomingMessage): void {
  if (response.rawHeaders.length > 64) throw new Error();
  const seen = new Set<string>();
  for (let index = 0; index < response.rawHeaders.length; index += 2) {
    const name = response.rawHeaders[index]!.toLowerCase();
    if (seen.has(name)) throw new Error();
    seen.add(name);
  }
}

function contentLength(length: string | undefined, maximumBytes: number): number | undefined {
  if (length === undefined) return undefined;
  if (!/^(0|[1-9][0-9]*)$/.test(length) || Number(length) > maximumBytes) throw new Error();
  return Number(length);
}

function headers(response: IncomingMessage, maximumBytes: number, type: RegExp): number | undefined {
  countHeaders(response);
  const length = response.headers['content-length'];
  const transfer = response.headers['transfer-encoding'];
  const encoding = response.headers['content-encoding'];
  if (transfer !== undefined && (transfer !== 'chunked' || length !== undefined)) throw new Error();
  if (encoding !== undefined && encoding !== 'identity') throw new Error();
  if (!type.test(response.headers['content-type'] ?? '')) throw new Error();
  return contentLength(length, maximumBytes);
}

const JSON_TYPE = /^application\/json(?:;\s*charset=utf-8)?$/i;
const OCTET_TYPE = /^application\/octet-stream$/;
export interface ByteSink {
  write(chunk: Buffer): void;
}

/** Passes a bounded binary reply on as it arrives; nothing is retained here. */
export function receiveBytes(
  response: IncomingMessage,
  maximumBytes: number,
  sink: ByteSink,
  complete: (value: unknown) => void,
  fail: () => void,
): void {
  let expected: number | undefined;
  try {
    expected = headers(response, maximumBytes, OCTET_TYPE);
  } catch {
    fail();
    return;
  }
  let size = 0;
  let failed = false;
  response.on('data', (chunk: Buffer) => {
    if (failed) return;
    size += chunk.byteLength;
    if (size > maximumBytes) {
      failed = true;
      fail();
      return;
    }
    sink.write(chunk);
  });
  response.once('end', () => {
    if (failed) return;
    const short = !response.complete || (expected !== undefined && expected !== size);
    if (short || response.rawTrailers?.length) fail();
    else complete(undefined);
  });
}

/** Completion is data only; the native owner separately waits for close events. */
export function receiveJson(
  response: IncomingMessage,
  maximumBytes: number,
  complete: (value: unknown) => void,
  fail: () => void,
): void {
  let expected: number | undefined;
  try {
    expected = headers(response, maximumBytes, JSON_TYPE);
  } catch {
    fail();
    return;
  }
  const body = Buffer.allocUnsafe(maximumBytes);
  let size = 0;
  let fragments = 0;
  let failed = false;
  response.on('data', (chunk: Buffer) => {
    if (failed) return;
    if (++fragments > 4096 || size + chunk.byteLength > maximumBytes) {
      failed = true;
      fail();
      return;
    }
    body.set(chunk, size);
    size += chunk.byteLength;
  });
  response.once('end', () => {
    if (failed) return;
    try {
      if (!response.complete || (expected !== undefined && expected !== size)) throw new Error();
      // Node exposes trailers only after EOF; runner JSON has no trailer semantics.
      if (response.rawTrailers?.length) throw new Error();
      complete(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, size))) as unknown);
    } catch {
      fail();
    }
  });
}
