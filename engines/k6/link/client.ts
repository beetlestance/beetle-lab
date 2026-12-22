import { request } from 'node:http';
import { request as secureRequest } from 'node:https';
import type { IncomingMessage, OutgoingHttpHeaders } from 'node:http';
import type {
  EngineLinkCompletion,
  EngineLinkDownload,
  EngineLinkRegistration,
  EngineLinkRenewal,
  EngineLinkUpload,
} from '@beetle/contracts/engine-link';

export class LinkError extends Error {
  constructor(readonly status: number) {
    super(`Agent refused the engine (${status})`);
  }
}
interface Reply {
  readonly status: number;
  readonly body: Buffer;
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
  });
}
/** The engine's HTTP client to the agent. The bearer token lives here and nowhere the wrapper or k6 can read. */
export class AgentLink {
  private token: string;
  private readonly base: URL;
  constructor(base: string, launch: string) {
    this.base = new URL(base);
    this.token = launch;
  }
  private open(method: string, path: string, headers: OutgoingHttpHeaders = {}) {
    return request({
      host: this.base.hostname,
      port: this.base.port,
      method,
      path,
      headers: { ...headers, authorization: `Bearer ${this.token}` },
      timeout: 30_000,
    });
  }
  private send(
    method: string,
    path: string,
    body?: Buffer | string,
    headers: OutgoingHttpHeaders = {},
  ): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : Buffer.from(body);
      const req = this.open(method, path, { ...headers, ...(payload ? { 'content-length': payload.length } : {}) });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.on('response', (response) => collect(response).then(resolve, reject));
      req.end(payload);
    });
  }
  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const reply = await this.send(
      method,
      path,
      body === undefined ? undefined : JSON.stringify(body),
      body === undefined ? {} : { 'content-type': 'application/json' },
    );
    if (reply.status !== 200) throw new LinkError(reply.status);
    return JSON.parse(reply.body.toString('utf8')) as T;
  }
  async register(): Promise<EngineLinkRegistration> {
    const value = await this.json<EngineLinkRegistration>('POST', '/engine/v1/register');
    this.token = value.token;
    return value;
  }
  async renew(): Promise<EngineLinkRenewal> {
    const value = await this.json<EngineLinkRenewal>('POST', '/engine/v1/renew');
    this.token = value.token;
    return value;
  }
  /**
   * The one place an input arrives from (plan EP3): a file the agent put in the artefact store is read from
   * its signed URL, with no token sent; any other file comes from the agent. The caller drains the stream.
   */
  download(file: EngineLinkDownload): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const req = file.url
        ? (file.url.startsWith('https:') ? secureRequest : request)(file.url, { method: 'GET', timeout: 30_000 })
        : this.open('GET', `/engine/v1/files/${file.kind}/${encodeURIComponent(file.name)}`);
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.on('response', (response) => {
        if (response.statusCode === 200) resolve(response);
        else {
          response.resume();
          reject(new LinkError(response.statusCode ?? 0));
        }
      });
      req.end();
    });
  }
  async live(frame: Uint8Array): Promise<void> {
    const reply = await this.send('PUT', '/engine/v1/live', Buffer.from(frame), {
      'content-type': 'application/octet-stream',
    });
    if (reply.status !== 204) throw new LinkError(reply.status);
  }
  /** Opens one ordered upload. The caller writes the body, then ends it and awaits `done`. */
  upload(index: number, file: EngineLinkUpload) {
    const req = this.open('PUT', `/engine/v1/output/${index}?path=${encodeURIComponent(file.path)}`, {
      'content-length': file.size,
      'content-type': 'application/octet-stream',
      'x-beetle-sha256': file.sha256,
    });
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
  async complete(value: EngineLinkCompletion): Promise<void> {
    const reply = await this.send('POST', '/engine/v1/complete', JSON.stringify(value), {
      'content-type': 'application/json',
    });
    if (reply.status !== 204) throw new LinkError(reply.status);
  }
}
