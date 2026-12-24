import { request } from 'node:http';
import { request as secureRequest } from 'node:https';
import type { ClientRequest, IncomingMessage, OutgoingHttpHeaders } from 'node:http';
import { ENGINE_LINK_LOAD_ENDED_PATH } from '@beetle/contracts/engine-link';
import type {
  EngineLinkCompletion,
  EngineLinkDownload,
  EngineLinkRegistration,
  EngineLinkRenewal,
  EngineLinkUpload,
} from '@beetle/contracts/engine-link';

/** The agent answered and refused. */
export class LinkError extends Error {
  constructor(readonly status: number) {
    super(`Agent refused the engine (${status})`);
  }
}
/** An input file the engine cannot trust: the store or agent refused it, or its size or bytes are not the ones offered. */
export class InputRefused extends Error {
  constructor(readonly why: 'integrity' | 'refused') {
    super(`Input refused (${why})`);
  }
}
/** Nothing answered in time: the call was abandoned by its own timer (connect, idle or overall). */
export class LinkTimeout extends Error {
  constructor(readonly limit: 'connect' | 'idle' | 'overall') {
    super(`Engine link timed out (${limit})`);
  }
}
/**
 * The agent or the store could not be reached or stopped answering: a timeout, or a failed connection.
 * Only these can be retried, and only these mean the run's engine is lost rather than refused.
 */
export function unreachable(error: unknown): boolean {
  if (error instanceof LinkTimeout) return true;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z]+$/u.test(code);
}
interface Reply {
  readonly status: number;
  readonly body: Buffer;
}
/** How long a call may take to connect, to go quiet, and in all. A blackholed network ends every call at these. */
export interface Limits {
  readonly connectMs: number;
  readonly idleMs: number;
  readonly overallMs: number;
}
export const CONNECT_MS = 5_000;
export const IDLE_MS = 10_000;
/**
 * Decision 085: an upload is answered only once the agent's disk has taken it, so it waits past the agent's
 * own 30 s stall bound. It is not retried. A dead network still ends the run through the renewal watchdog.
 */
const STORED_IDLE_MS = 40_000;
/** A file's whole transfer may take this plus one second for each 256 KiB, however slowly the network goes. */
const TRANSFER_BASE_MS = 60_000;
const TRANSFER_CHUNK = 262_144;
export const transferLimits = (bytes: number, idleMs = IDLE_MS): Limits => ({
  connectMs: CONNECT_MS,
  idleMs,
  overallMs: TRANSFER_BASE_MS + Math.ceil(bytes / TRANSFER_CHUNK) * 1000,
});
/** Small calls: renew is tried twice inside the 15 s renewal tick; live frames are dropped, not retried. */
interface Policy {
  readonly attempts: number;
  readonly overallMs: number;
  readonly backoffMs: number;
}
const ONCE: Policy = { attempts: 1, overallMs: 15_000, backoffMs: 0 };
const RENEW: Policy = { attempts: 2, overallMs: 6_000, backoffMs: 500 };
const LIVE: Policy = { attempts: 1, overallMs: 4_000, backoffMs: 0 };
const DOWNLOAD_ATTEMPTS = 3;
const DOWNLOAD_BACKOFF_MS = 1_000;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** Destroys the request when it cannot connect, goes quiet, or takes too long in all; every timer ends with the request. */
function guard(req: ClientRequest, limits: Limits): void {
  const timers: NodeJS.Timeout[] = [];
  const expire = (limit: 'connect' | 'idle' | 'overall') => req.destroy(new LinkTimeout(limit));
  timers.push(setTimeout(() => expire('overall'), limits.overallMs));
  req.setTimeout(limits.idleMs, () => expire('idle'));
  req.once('socket', (socket) => {
    if (!socket.connecting) return;
    const connect = setTimeout(() => expire('connect'), limits.connectMs);
    timers.push(connect);
    socket.once('connect', () => clearTimeout(connect));
  });
  req.once('close', () => timers.forEach(clearTimeout));
}
const MAX_REPLY_BYTES = 1_048_576;
function collect(response: IncomingMessage): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    response.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_REPLY_BYTES) response.destroy(new Error('reply'));
      else chunks.push(chunk);
    });
    response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) }));
    response.on('error', reject);
    response.on('aborted', () => reject(new LinkTimeout('idle')));
  });
}
interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: Buffer | string | undefined;
  readonly headers?: OutgoingHttpHeaders;
  readonly policy: Policy;
  readonly accepted: number;
}
/** A refusal is the agent's answer; a 5xx is a failure to answer and may be tried again. */
const retryable = (error: unknown): boolean =>
  unreachable(error) || (error instanceof LinkError && error.status >= 500);
/** The engine's HTTP client to the agent. The bearer token lives here and nowhere the wrapper or k6 can read. */
export class AgentLink {
  private token: string;
  private readonly base: URL;
  constructor(base: string, launch: string) {
    this.base = new URL(base);
    this.token = launch;
  }
  private open(method: string, path: string, headers: OutgoingHttpHeaders, limits: Limits): ClientRequest {
    const req = request({
      host: this.base.hostname,
      port: this.base.port,
      method,
      path,
      headers: { ...headers, authorization: `Bearer ${this.token}` },
    });
    guard(req, limits);
    return req;
  }
  private send(
    method: string,
    path: string,
    body: Buffer | string | undefined,
    headers: OutgoingHttpHeaders,
    overallMs: number,
  ): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : Buffer.from(body);
      const limits = { connectMs: CONNECT_MS, idleMs: IDLE_MS, overallMs };
      const req = this.open(
        method,
        path,
        { ...headers, ...(payload ? { 'content-length': payload.length } : {}) },
        limits,
      );
      req.on('error', reject);
      req.on('response', (response) => collect(response).then(resolve, reject));
      req.end(payload);
    });
  }
  /** One call, tried as many times as its policy allows while the failure is one that may pass. */
  private async call(spec: Call): Promise<Reply> {
    const { method, path, body, headers = {}, policy, accepted } = spec;
    for (let attempt = 1; ; attempt++) {
      try {
        const reply = await this.send(method, path, body, headers, policy.overallMs);
        if (reply.status !== accepted) throw new LinkError(reply.status);
        return reply;
      } catch (error) {
        if (attempt >= policy.attempts || !retryable(error)) throw error;
        await sleep(policy.backoffMs);
      }
    }
  }
  private async json<T>(method: string, path: string, policy: Policy, body?: unknown): Promise<T> {
    const reply = await this.call({
      method,
      path,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      policy,
      accepted: 200,
    });
    return JSON.parse(reply.body.toString('utf8')) as T;
  }
  async register(): Promise<EngineLinkRegistration> {
    const value = await this.json<EngineLinkRegistration>('POST', '/engine/v1/register', ONCE);
    this.token = value.token;
    return value;
  }
  async renew(): Promise<EngineLinkRenewal> {
    const value = await this.json<EngineLinkRenewal>('POST', '/engine/v1/renew', RENEW);
    this.token = value.token;
    return value;
  }
  private fetch(file: EngineLinkDownload): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const limits = transferLimits(file.size);
      const req = file.url
        ? (file.url.startsWith('https:') ? secureRequest : request)(file.url, { method: 'GET' })
        : this.open('GET', `/engine/v1/files/${file.kind}/${encodeURIComponent(file.name)}`, {}, limits);
      if (file.url) guard(req, limits);
      req.on('error', reject);
      req.on('response', (response) => {
        const status = response.statusCode ?? 0;
        if (status === 200) return resolve(response);
        response.resume();
        reject(status < 500 && status !== 401 ? new InputRefused('refused') : new LinkError(status));
      });
      req.end();
    });
  }
  /**
   * The one place an input arrives from (plan EP3): a file the agent put in the artefact store is read from
   * its signed URL, with no token sent; any other file comes from the agent. Only the start of the transfer is
   * tried again (three attempts, a second apart); once the body flows, a stall ends the transfer. The caller drains the stream.
   */
  async download(file: EngineLinkDownload): Promise<IncomingMessage> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.fetch(file);
      } catch (error) {
        if (attempt >= DOWNLOAD_ATTEMPTS || !retryable(error)) throw error;
        await sleep(DOWNLOAD_BACKOFF_MS);
      }
    }
  }
  async live(frame: Uint8Array): Promise<void> {
    await this.call({
      method: 'PUT',
      path: '/engine/v1/live',
      body: Buffer.from(frame),
      headers: { 'content-type': 'application/octet-stream' },
      policy: LIVE,
      accepted: 204,
    });
  }
  async loadEnded(): Promise<void> {
    await this.call({
      method: 'POST',
      path: ENGINE_LINK_LOAD_ENDED_PATH,
      body: undefined,
      policy: RENEW,
      accepted: 204,
    });
  }
  /** Opens one ordered upload. The caller writes the body, then ends it and awaits `done`; a stall destroys it. */
  upload(index: number, file: EngineLinkUpload) {
    const req = this.open(
      'PUT',
      `/engine/v1/output/${index}?path=${encodeURIComponent(file.path)}`,
      { 'content-length': file.size, 'content-type': 'application/octet-stream', 'x-beetle-sha256': file.sha256 },
      transferLimits(file.size, STORED_IDLE_MS),
    );
    const done = new Promise<void>((resolve, reject) => {
      req.on('error', reject);
      req.on('response', (response) => {
        void collect(response).then(
          (reply) => (reply.status === 204 ? resolve() : reject(new LinkError(reply.status))),
          reject,
        );
      });
    });
    return { req, done };
  }
  /** The upload set is whole once and not retried: a second answer cannot tell a lost reply from a refusal. */
  async complete(value: EngineLinkCompletion): Promise<void> {
    await this.call({
      method: 'POST',
      path: '/engine/v1/complete',
      body: JSON.stringify(value),
      headers: { 'content-type': 'application/json' },
      policy: ONCE,
      accepted: 204,
    });
  }
}
