import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import {
  ENGINE_LINK_LOAD_ENDED_PATH,
  ENGINE_LINK_MAX_FILES,
  ENGINE_LINK_MAX_LIVE_BYTES,
  ENGINE_LINK_NAME,
  ENGINE_LINK_TOKEN_TTL_MS,
} from '@beetle/contracts/engine-link';
import type {
  EngineLinkCompletion,
  EngineLinkDownload,
  EngineLinkKind,
  EngineLinkRegistration,
} from '@beetle/contracts/engine-link';
import type { EngineReportHub } from './hub.js';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import type { StoredInputs } from './object-inputs.js';
import { inventory, staged } from './inventory.js';
import { described, storedFiles } from './stored.js';
import type { StoredFile } from './stored.js';
import type { Session } from './session.js';
import { receiveFile, UploadError } from './upload.js';

const MAX_JSON_BYTES = 65_536;
const bearer = (request: IncomingMessage): string =>
  /^Bearer ([A-Za-z0-9._-]{1,512})$/u.exec(request.headers.authorization ?? '')?.[1] ?? '';
function reply(response: ServerResponse, status: number, body?: unknown): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const text = body === undefined ? '' : JSON.stringify(body);
  response.writeHead(
    status,
    body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) },
  );
  response.end(text);
}
async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new Error('body');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
/** What the listener knows of the artefact store: the reader, and whether engines are handed signed URLs. */
export interface ListenerStore {
  readonly inputs: StoredInputs;
  readonly presign: boolean;
}
/** Inputs the backend published to the store are not on the agent's disk; the engine reads them by URL or through the agent. */
async function withStored(store: ListenerStore, session: Session, listed: readonly EngineLinkDownload[]) {
  const files = await storedFiles(session.folders.input, new Set(listed.map((file) => file.name)));
  const result = [...listed];
  for (const file of files)
    result.push(described(file, store.presign ? await store.inputs.url(file.input) : undefined));
  if (result.length > ENGINE_LINK_MAX_FILES) throw new Error('inventory');
  return result;
}
async function register(
  hub: EngineReportHub,
  request: IncomingMessage,
  response: ServerResponse,
  store?: ListenerStore,
): Promise<void> {
  const name = /^Bearer ([A-Za-z0-9-]{1,128}):/u.exec(request.headers.authorization ?? '')?.[1] ?? '';
  const launch = (request.headers.authorization ?? '').slice(`Bearer ${name}:`.length);
  const found = hub.register(name, launch);
  if (!found) return reply(response, 401);
  const listed = await inventory(found.session.folders).catch(() => undefined);
  const files = listed && (store ? await withStored(store, found.session, listed).catch(() => undefined) : listed);
  if (!files) return reply(response, 500);
  const value: EngineLinkRegistration = { token: found.token, expiresInMs: found.expiresAt - Date.now(), files };
  reply(response, 200, value);
}
/** Streams the stored object, counting its bytes and hashing them; a mismatch breaks the response, as a short body would. */
function checked(file: StoredFile): Transform {
  const hash = createHash('sha256');
  let size = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      hash.update(chunk);
      done(null, chunk);
    },
    flush(done) {
      done(size === file.input.bytes && hash.digest('hex') === file.input.sha256 ? null : new Error('integrity'));
    },
  });
}
async function fromStore(store: ListenerStore, session: Session, name: string, response: ServerResponse) {
  // The file is not on the agent's disk, which is why the download came here.
  const file = (await storedFiles(session.folders.input, new Set()).catch(() => [])).find((item) => item.name === name);
  const object = file && (await store.inputs.open(file.input).catch(() => undefined));
  if (!file || !object) return reply(response, 404);
  response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': file.input.bytes });
  await pipeline(object, checked(file), response).catch(() => response.destroy());
}
async function download(call: Call, kind: EngineLinkKind, name: string) {
  const { session, response } = call;
  const folder = kind === 'input' ? session.folders.input : session.folders.secrets;
  if (!folder || !ENGINE_LINK_NAME.test(name)) return reply(response, 404);
  const file = await staged(folder, name).catch(() => undefined);
  if (!file)
    return kind === 'input' && call.store ? fromStore(call.store, session, name, response) : reply(response, 404);
  const size = (await file.handle.stat()).size;
  response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size });
  await pipeline(file.stream, response).catch(() => undefined);
}
const refusals = { budget: 413, invalid: 400 } as const;
const uploadable = (session: Session, index: number): boolean =>
  !session.completion && !session.uploading && index === session.uploads.length && index < ENGINE_LINK_MAX_FILES;
async function output(session: Session, request: IncomingMessage, response: ServerResponse, index: number) {
  if (!uploadable(session, index)) return reply(response, 409);
  const url = new URL(request.url ?? '', 'http://engine');
  session.uploading = true;
  try {
    const file = await receiveFile({
      folder: session.folders.output,
      index,
      path: url.searchParams.get('path') ?? '',
      declaredSha256: String(request.headers['x-beetle-sha256'] ?? ''),
      declaredSize: Number(request.headers['content-length']),
      body: request,
      budget: session,
    });
    session.uploads.push(file);
    reply(response, 204);
  } catch (error) {
    const reason = error instanceof UploadError ? error.reason : 'io';
    reply(response, reason === 'budget' || reason === 'invalid' ? refusals[reason] : 422);
  } finally {
    session.uploading = false;
  }
}
interface Call {
  readonly hub: EngineReportHub;
  readonly session: Session;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly match: RegExpExecArray;
  readonly store: ListenerStore | undefined;
}
const routes: readonly { method: string; path: RegExp; handle(call: Call): Promise<void> | void }[] = [
  {
    method: 'GET',
    path: /^\/engine\/v1\/files\/(input|secret)\/([^/]+)$/u,
    handle: (c) => download(c, c.match[1] as EngineLinkKind, decodeURIComponent(c.match[2]!)),
  },
  {
    method: 'POST',
    path: /^\/engine\/v1\/renew$/u,
    handle: (c) =>
      reply(c.response, 200, { token: c.hub.rotate(c.session).token, expiresInMs: ENGINE_LINK_TOKEN_TTL_MS }),
  },
  {
    method: 'PUT',
    path: /^\/engine\/v1\/live$/u,
    handle: async (c) =>
      reply(c.response, c.hub.storeFrame(c.session, await readBody(c.request, ENGINE_LINK_MAX_LIVE_BYTES)) ? 204 : 400),
  },
  {
    method: 'POST',
    path: new RegExp(`^${ENGINE_LINK_LOAD_ENDED_PATH}$`, 'u'),
    handle: (c) => {
      c.session.loadEnded = true;
      reply(c.response, 204);
    },
  },
  {
    method: 'PUT',
    path: /^\/engine\/v1\/output\/([0-9]{1,3})$/u,
    handle: (c) => output(c.session, c.request, c.response, Number(c.match[1])),
  },
  {
    method: 'POST',
    path: /^\/engine\/v1\/complete$/u,
    handle: async (c) => {
      const body = (await readBody(c.request, MAX_JSON_BYTES)).toString('utf8');
      const done = c.hub.complete(c.session, JSON.parse(body) as EngineLinkCompletion);
      reply(c.response, done ? 204 : 409);
    },
  },
];
async function authorized(
  hub: EngineReportHub,
  request: IncomingMessage,
  response: ServerResponse,
  store?: ListenerStore,
): Promise<void> {
  const auth = hub.authenticate(bearer(request));
  if (!auth.ok) return reply(response, 401);
  const pathname = new URL(request.url ?? '', 'http://engine').pathname;
  for (const route of routes) {
    const match = request.method === route.method ? route.path.exec(pathname) : null;
    if (match) return route.handle({ hub, session: auth.session, request, response, match, store });
  }
  reply(response, 404);
}
/** The callback listener on the private engine network. Authority is the token alone. */
export function createEngineListener(hub: EngineReportHub, store?: ListenerStore): Server {
  const server = createServer((request, response) => {
    const route =
      request.method === 'POST' && request.url === '/engine/v1/register'
        ? register(hub, request, response, store)
        : authorized(hub, request, response, store);
    route.catch(() => reply(response, 400));
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 32;
  return server;
}
