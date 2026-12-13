import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { S3Target } from './config.js';
import { address } from './config.js';
import { EMPTY_SHA256, canonicalQuery, signRequest } from './sigv4.js';
import type { CredentialSource } from './credentials.js';
import { S3Error, s3Fail } from './errors.js';
import type { Attempt, S3Failure } from './errors.js';
import { ConsumerError, TransportError, exchange } from './transport.js';
import type { HttpIo, Reply } from './transport.js';

/** Silence bound per request, never longer than the job's remaining no-progress window. */
export const REQUEST_TIMEOUT_MS = 15_000;
/** Attempts per non-streaming request: the first and two retries of a retryable failure. */
export const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [100, 400];
/** Error and control bodies (XML) are collected up to 64 KiB. */
export const CONTROL_BYTES = 65_536;
const META = 'x-amz-meta-';

export interface S3Request {
  readonly method: 'GET' | 'HEAD' | 'PUT' | 'POST' | 'DELETE';
  readonly key: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  /** Hex SHA-256 of the body when the caller already has it. */
  readonly payloadHash?: string;
  /** Statuses that count as success; anything else is classified. */
  readonly accept: readonly number[];
  readonly maxBytes?: number;
  /** Streams the body; a streaming request is sent once and never retried here. */
  readonly onChunk?: (bytes: Uint8Array) => Promise<void>;
}
export interface ObjectHead {
  readonly bytes: number;
  readonly etag: string;
  /** `x-amz-checksum-sha256`: base64, with `-N` for a multipart object. Empty when absent. */
  readonly checksum: string;
  /** `x-amz-meta-*` values, keyed without the prefix. */
  readonly meta: Readonly<Record<string, string>>;
  /** `Last-Modified` in epoch milliseconds (whole seconds); null when absent or unreadable. */
  readonly lastModified: number | null;
}
function header(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name];
  return typeof value === 'string' ? value : '';
}
function errorCode(body: Buffer): string {
  return /<Code>([A-Za-z0-9.]{1,64})<\/Code>/.exec(body.toString('utf8'))?.[1] ?? '';
}
const RETRY_CODES = new Set(['RequestTimeout', 'BadDigest', 'XAmzContentSHA256Mismatch', 'IncompleteBody', 'SlowDown']);
const EXPIRED_CODES = new Set(['ExpiredToken', 'InvalidAccessKeyId', 'InvalidToken', 'TokenRefreshRequired']);
/** Status and S3 error code to a fixed category (see `errors.ts`). */
export function classify(status: number, body: Buffer): S3Failure {
  const code = errorCode(body);
  if (status === 404) return 'missing';
  if (status === 412) return 'changed';
  if (status === 401 || status === 403) return EXPIRED_CODES.has(code) ? 'expired' : 'denied';
  if (status === 408 || status === 429 || status >= 500 || RETRY_CODES.has(code)) return 'unavailable';
  return 'rejected';
}
function retryable(error: unknown): boolean {
  if (error instanceof S3Error) return error.kind === 'unavailable' || error.kind === 'expired';
  return error instanceof TransportError && (error.kind === 'network' || error.kind === 'timeout');
}
/** Backoff that ends early on abort; the caller's next check reports why. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
export function parseHead(headers: IncomingHttpHeaders): ObjectHead {
  const length = header(headers, 'content-length');
  const etag = header(headers, 'etag');
  if (!/^\d{1,15}$/.test(length) || !etag || etag.length > 256) s3Fail('integrity');
  const meta: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.startsWith(META) && typeof value === 'string') meta[name.slice(META.length)] = value;
  }
  const modified = Date.parse(header(headers, 'last-modified'));
  return {
    bytes: Number(length),
    etag,
    checksum: header(headers, 'x-amz-checksum-sha256'),
    meta,
    lastModified: Number.isSafeInteger(modified) ? modified : null,
  };
}
/**
 * A minimal S3 client: signed single requests with bounded bodies, timeouts and retries.
 * Retries cover transport failures, timeouts, 5xx and throttling, with fixed backoff inside
 * the job's window; expired temporary credentials are re-resolved once per attempt.
 */
export class S3Client {
  constructor(
    readonly target: S3Target,
    private readonly credentials: CredentialSource,
    private readonly io: HttpIo,
    private readonly now: () => Date = () => new Date(),
  ) {}
  async send(request: S3Request, attempt: Attempt): Promise<Reply> {
    const attempts = request.onChunk ? 1 : MAX_ATTEMPTS;
    for (let index = 0; ; index++) {
      attempt.check();
      try {
        return await this.once(request, attempt);
      } catch (error) {
        if (error instanceof ConsumerError || !retryable(error) || index + 1 >= attempts) throw error;
        if (error instanceof S3Error && error.kind === 'expired') this.credentials.invalidate();
        await sleep(Math.min(BACKOFF_MS[index] ?? 400, attempt.remainingMs()), attempt.signal);
      }
    }
  }
  private async once(request: S3Request, attempt: Attempt): Promise<Reply> {
    const credentials = await this.credentials.resolve(attempt);
    attempt.check();
    const place = address(this.target, request.key);
    const query = request.query ?? {};
    const search = canonicalQuery(query);
    const payloadHash =
      request.payloadHash ?? (request.body ? createHash('sha256').update(request.body).digest('hex') : EMPTY_SHA256);
    const headers = signRequest(
      {
        method: request.method,
        host: place.host,
        path: place.path,
        query,
        headers: request.headers ?? {},
        payloadHash,
        region: this.target.region,
        now: this.now(),
      },
      credentials,
    );
    const reply = await exchange(this.io, {
      protocol: this.target.protocol,
      hostname: place.hostname,
      port: this.target.port,
      method: request.method,
      path: search ? `${place.path}?${search}` : place.path,
      headers,
      ...(request.body ? { body: request.body } : {}),
      signal: attempt.signal,
      timeoutMs: Math.max(1, Math.min(REQUEST_TIMEOUT_MS, attempt.remainingMs())),
      maxBytes: request.maxBytes ?? CONTROL_BYTES,
      ...(request.onChunk && {
        onChunk: request.onChunk,
        streamWhen: (status: number) => request.accept.includes(status),
      }),
    });
    attempt.progress();
    if (!request.accept.includes(reply.status)) throw new S3Error(classify(reply.status, reply.body));
    return reply;
  }
  /** HEAD with the stored checksum requested; undefined for 404. */
  async head(key: string, attempt: Attempt): Promise<ObjectHead | undefined> {
    try {
      const reply = await this.send(
        { method: 'HEAD', key, headers: { 'x-amz-checksum-mode': 'ENABLED' }, accept: [200], maxBytes: 0 },
        attempt,
      );
      return parseHead(reply.headers);
    } catch (error) {
      if (error instanceof S3Error && error.kind === 'missing') return undefined;
      throw error;
    }
  }
  /** A small whole object (the marker); undefined for 404. */
  async getSmall(key: string, maxBytes: number, attempt: Attempt): Promise<Buffer | undefined> {
    try {
      return (await this.send({ method: 'GET', key, accept: [200], maxBytes }, attempt)).body;
    } catch (error) {
      if (error instanceof S3Error && error.kind === 'missing') return undefined;
      throw error;
    }
  }
  async delete(key: string, attempt: Attempt): Promise<void> {
    await this.send({ method: 'DELETE', key, accept: [200, 204] }, attempt);
  }
}
