import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { apiOperations, createApiClient, validateApi } from '@beetle/contracts/api';
import type {
  ApiClient,
  ApiClientFailure,
  ApiClientResult,
  BrowserSession,
  ExportJob,
  ExportParams,
} from '@beetle/contracts/api';
import { pause, value } from '../public-api.js';
export const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * One public exchange as failure evidence: when, which route (identifiers replaced), the status
 * and the closed `ApiError` code. Never a header, cookie, CSRF token or body.
 */
export interface PublicExchange {
  readonly atMs: number;
  readonly durationMs: number;
  readonly method: string;
  readonly route: string;
  readonly status: number | null;
  readonly code: string | null;
  readonly error: 'transport' | 'timeout' | null;
}
const EXCHANGES = 64;
const exchanges: PublicExchange[] = [];
/** The last public exchanges of this process, oldest first, across every session it opened. */
export function recentExchanges(): PublicExchange[] {
  return [...exchanges];
}
export function publicRoute(pathname: string): string {
  return pathname
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, ':id')
    .replace(/[^A-Za-z0-9/:._-]/gu, '?')
    .slice(0, 160);
}
function remember(exchange: PublicExchange): void {
  exchanges.push(exchange);
  if (exchanges.length > EXCHANGES) exchanges.shift();
}
/** The closed error code of a refusal, read from a copy so the caller's body is untouched. */
async function refusalCode(response: Response): Promise<string | null> {
  if (response.ok || response.headers.get('content-type')?.split(';')[0]?.toLowerCase() !== 'application/json')
    return null;
  try {
    const text = await response.clone().text();
    if (text.length > 4096) return null;
    const checked = validateApi('ApiError', JSON.parse(text));
    return checked.ok ? checked.value.code : null;
  } catch {
    return null;
  }
}
/** One request through `send`, remembered as a `PublicExchange` whether it answers or throws. */
async function journaled(send: typeof fetch, url: URL, init: RequestInit & { method: string }): Promise<Response> {
  const started = performance.now();
  const base = { atMs: Math.round(started), method: init.method, route: publicRoute(url.pathname) };
  const elapsed = () => Math.round(performance.now() - started);
  let response: Response;
  try {
    response = await send(url, init);
  } catch (error) {
    const timeout = error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name);
    remember({ ...base, durationMs: elapsed(), status: null, code: null, error: timeout ? 'timeout' : 'transport' });
    throw error;
  }
  remember({ ...base, durationMs: elapsed(), status: response.status, code: await refusalCode(response), error: null });
  return response;
}
/**
 * How long a read waits through busy refusals. The metadata worker's progress watchdog fails
 * storage after 5 s without a completion, so a large-read slot frees within this window or
 * storage has failed and the refusal is no longer momentary.
 */
export const BUSY_READ_WINDOW_MS = 5000;
/**
 * The documented momentary refusal of a read: the backend admits two large metadata reads at
 * once (run events, results, artifact lists, suites) and refuses a third at once with a
 * retryable 503 instead of queueing it; a run ingesting events or collecting outputs holds
 * those slots (web/src/app/queries.ts, `retryBusyRead`, applies the same rule).
 */
export function busyRefusal(error: ApiClientFailure): boolean {
  const code = (error.protocol as { code?: unknown; retryable?: unknown } | undefined)?.code;
  return (
    error.kind === 'protocol' &&
    error.status === 503 &&
    (error.protocol as { retryable?: unknown } | undefined)?.retryable === true &&
    (code === 'storage_unavailable' || code === 'capacity_unavailable')
  );
}
type Operation = (input?: { signal?: AbortSignal }) => Promise<ApiClientResult<unknown>>;
const attempts = new WeakMap<ApiClient, ApiClient>();
/**
 * The single-attempt client behind a `busyReads` client (any other client unchanged). Latency
 * measurement windows time one HTTP exchange per call and record a busy refusal as an
 * unavailable read; waiting through refusals would charge up to `BUSY_READ_WINDOW_MS` of
 * harness retries to one measured call.
 */
export function singleAttempt(api: ApiClient): ApiClient {
  return attempts.get(api) ?? api;
}
/**
 * The harness follows the public read contract the app follows: a GET that meets a busy
 * refusal is read again within `BUSY_READ_WINDOW_MS`; any other result returns unchanged.
 * Mutations are never repeated. Every refused attempt stays in `recentExchanges`.
 */
export function busyReads(api: ApiClient, now: () => number = () => performance.now()): ApiClient {
  const calls = api as unknown as Record<string, Operation>;
  const wrapped = Object.freeze(
    Object.fromEntries(
      apiOperations.map((operation) => {
        const call = calls[operation.name]!;
        if (operation.method !== 'GET') return [operation.name, call];
        const read: Operation = async (input) => {
          const deadline = now() + BUSY_READ_WINDOW_MS;
          for (;;) {
            const result = await call(input);
            if (result.ok || !busyRefusal(result.error) || input?.signal?.aborted || now() >= deadline) return result;
            await pause();
          }
        };
        return [operation.name, read];
      }),
    ),
  ) as unknown as ApiClient;
  attempts.set(wrapped, singleAttempt(api));
  return wrapped;
}
/** Same-origin public TCP; cookie/CSRF are retained in memory, never evidence output. */
export async function automaticSession(origin: string, transport?: typeof fetch, maximumRequests = 256) {
  assert(Number.isSafeInteger(maximumRequests) && maximumRequests >= 256 && maximumRequests <= 8192);
  let cookie = '';
  let requests = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert(url.origin === origin && url.pathname.startsWith('/api/v2/') && ++requests <= maximumRequests);
    const headers = new Headers(init?.headers);
    headers.set('origin', origin);
    if (cookie) headers.set('cookie', cookie);
    const method = init?.method ?? 'GET';
    const response = await journaled(transport ?? fetch, url, { ...init, method, headers, redirect: 'error' });
    const received = response.headers.get('set-cookie');
    if (received) {
      assert(received.length <= 4096);
      cookie = received.split(';')[0]!;
    }
    return response;
  };
  const options = { baseUrl: origin, fetch: fetcher, maximumBytes: 1048576, timeoutMs: 2000 };
  const initial = createApiClient(options);
  const prior = await readReadyPublic<BrowserSession | null>(async (signal) => {
    const result = await initial.getBrowserSession({ signal });
    return !result.ok && result.error.protocol?.code === 'unpaired' ? { ok: true, value: null } : result;
  });
  const session =
    prior ??
    value(
      await createApiClient({ ...options, headers: { 'X-Beetle-Local': '1' } }).openLocalBrowserSession({ body: {} }),
    );
  assert(cookie);
  const api = busyReads(createApiClient({ ...options, headers: { 'X-Beetle-CSRF': session.csrfToken } }));
  return {
    api,
    session,
    transport: fetcher,
    requests: () => requests,
    cookieDigest: () => hash(cookie),
    content: (path: string, headers: Record<string, string> = {}, signal?: AbortSignal) =>
      fetcher(new URL(path, origin), {
        headers,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
      }),
  };
}
export async function automaticClient(origin: string, transport?: typeof fetch) {
  const client = await automaticSession(origin, transport);
  try {
    const installation = await readReadyPublic((signal) => client.api.getInstallationSettings({ signal }));
    return { ...client, installation };
  } catch (error) {
    if (!(error instanceof Error) || error.message !== READINESS_DEADLINE) throw error;
    // Diagnosis only: the agent, host and pool facts behind an unready settings read.
    const status = await client.api.getInstallationStatus({ signal: AbortSignal.timeout(5000) });
    const facts = status.ok
      ? JSON.stringify({ agent: status.value.agent, host: status.value.host, pool: status.value.pool })
      : `status unavailable ${failureText(status.error)}`;
    error.cause = `${String(error.cause)}; ${facts}`.slice(0, 4096);
    throw error;
  }
}
const READINESS_DEADLINE = 'Public readiness deadline';
function failureText(error: ApiClientFailure): string {
  const code = (error.protocol as { code?: unknown } | undefined)?.code;
  return `${error.status ?? 0}/${error.kind}/${typeof code === 'string' ? code : '-'}`;
}
function transientRead(error: ApiClientFailure): boolean {
  if (error.kind === 'transport' || error.kind === 'timeout') return true;
  if (error.kind === 'protocol')
    return (
      error.protocol?.retryable === true &&
      typeof error.status === 'number' &&
      error.status >= 500 &&
      error.status < 600
    );
  return error.kind === 'response' && [502, 503, 504].includes(error.status ?? 0);
}
/** Trusted composition supplies GET operations only; never retry a mutation. */
export async function readReadyPublic<T>(read: (signal: AbortSignal) => Promise<ApiClientResult<T>>): Promise<T> {
  const deadline = performance.now() + 45000;
  const signal = AbortSignal.timeout(45000);
  let last = 'no response';
  for (let n = 0; n < 100 && performance.now() < deadline; n++) {
    const result = await read(signal);
    if (!result.ok) last = failureText(result.error);
    if (signal.aborted || performance.now() >= deadline)
      throw Error(READINESS_DEADLINE, { cause: `last refusal ${last}` });
    if (result.ok) return result.value;
    assert(
      transientRead(result.error),
      `Unexpected authenticated readiness refusal: ${result.error.status ?? 0}/${result.error.kind}`,
    );
    await pause();
  }
  throw Error(READINESS_DEADLINE, { cause: `last refusal ${last}` });
}
export async function exportReady(api: ApiClient, params: ExportParams): Promise<ExportJob> {
  const deadline = performance.now() + 60000;
  for (let calls = 0; calls < 160 && performance.now() < deadline; calls++) {
    const job = value(await api.getExport({ params }));
    if (['ready', 'failed', 'cancelled'].includes(job.state)) {
      assert.equal(job.state, 'ready', job.reason ?? job.state);
      return job;
    }
    await pause();
  }
  throw Error('Public export deadline');
}
export async function readContent(response: Response, maximum: number, maximumReads = 256): Promise<Buffer> {
  assert(response.body);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    assert(Number.isSafeInteger(maximumReads) && maximumReads >= 1 && maximumReads <= 4096);
    if (response.status !== 200) value({ ok: false, error: { kind: 'response', status: response.status } });
    for (let calls = 0; calls < maximumReads; calls++) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks, bytes);
      bytes += part.value.length;
      if (bytes > maximum) throw Error('Content bound');
      chunks.push(Buffer.from(part.value));
    }
    throw Error('Content fragment bound');
  } finally {
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
}
