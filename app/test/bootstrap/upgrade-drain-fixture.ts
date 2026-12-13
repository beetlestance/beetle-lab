import { mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { createApiClient } from '@beetle/contracts/api';
import type { UpgradeStatus } from '@beetle/contracts/api';
import { openApplication } from '../../src/bootstrap/api.js';
import type { Application } from '../../src/bootstrap/api.js';
import type { ArtefactStoreBinding } from '../../src/bootstrap/store-binding.js';
import { storageFixture } from '../storage/fixture.js';
import { options as exportOptions } from '../exports/fixture.js';

export const origin = 'http://127.0.0.1:43179';
const host = new URL(origin).host;
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
export interface Opened {
  readonly app: Application;
  readonly path: string;
  readonly inputs: string;
  readonly control: string;
}
export interface Request {
  readonly method: Method;
  readonly url: string;
  readonly payload?: string | Buffer | NodeJS.ReadableStream;
  readonly type?: string;
}

/** A real composed backend with an upgrade control directory and inputs, funded for queued runs and exports. */
export function drainFixture() {
  const storage = storageFixture();
  const applications = new Set<Application>();
  let sequence = 0;
  afterEach(async () => {
    await Promise.all([...applications].map((app) => app.close()));
    applications.clear();
  });
  async function open(
    options: { readonly fence?: string; readonly from?: Opened; readonly artefactStore?: ArtefactStoreBinding } = {},
  ): Promise<Opened> {
    const root = await realpath(storage.root());
    const name = `drain-${++sequence}`;
    const path = options.from?.path ?? storage.path();
    const inputs = options.from?.inputs ?? join(root, name, 'inputs');
    const control = options.from?.control ?? join(root, name, 'backend');
    await mkdir(control, { recursive: true, mode: 0o700 });
    const funded = exportOptions();
    const app = await openApplication({
      externalOrigin: origin,
      inputsDirectory: inputs,
      upgradeControl: control,
      ...(options.fence ? { upgradeFence: options.fence } : {}),
      ...(options.artefactStore ? { artefactStore: options.artefactStore } : {}),
      metadata: {
        path,
        workerUrl: storage.workerUrl(),
        ...funded,
        installation: funded.installation!,
        runtime: funded.runtime!,
      },
    });
    applications.add(app);
    return { app, path, inputs, control };
  }
  async function close(app: Application): Promise<void> {
    await app.close();
    applications.delete(app);
  }
  return { open, close };
}

/** A paired browser session speaking raw HTTP through `inject`, so bodies need not parse. */
export async function session(app: Application) {
  const paired = await app.server.inject({
    method: 'POST',
    url: '/api/v2/auth/pair',
    headers: { host, origin, 'content-type': 'application/json', 'x-beetle-pair': '1' },
    payload: JSON.stringify({ bootstrapToken: app.bootstrapToken }),
  });
  if (paired.statusCode !== 200) throw new Error(`Synthetic pairing failed: ${paired.statusCode}`);
  const cookie = String(paired.headers['set-cookie']).split(';')[0]!;
  const csrf = (paired.json() as { csrfToken: string }).csrfToken;
  const send = (request: Request) =>
    app.server.inject({
      method: request.method,
      url: request.url,
      headers: {
        host,
        origin,
        cookie,
        'x-beetle-csrf': csrf,
        ...(request.payload === undefined ? {} : { 'content-type': request.type ?? 'application/json' }),
      },
      ...(request.payload === undefined ? {} : { payload: request.payload }),
    });
  const json = async <T>(method: Method, url: string, body?: unknown, status?: number): Promise<T> => {
    const response = await send({ method, url, ...(body === undefined ? {} : { payload: JSON.stringify(body) }) });
    if (status !== undefined && response.statusCode !== status)
      throw new Error(`Synthetic ${method} ${url} replied ${response.statusCode}: ${response.body}`);
    return response.json() as T;
  };
  const upgrade = () => json<UpgradeStatus>('GET', '/api/v2/installation/upgrade', undefined, 200);
  // The generated client over the same session; the bootstrap token pairs only once.
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET') as Method;
    const body = typeof init?.body === 'string' ? init.body : undefined;
    const response = await send({
      method,
      url: url.pathname + url.search,
      ...(body === undefined ? {} : { payload: body }),
    });
    return new Response(response.body, {
      status: response.statusCode,
      headers: { 'content-type': 'application/json' },
    });
  };
  const api = createApiClient({ baseUrl: origin, fetch: fetcher });
  return { send, json, upgrade, api, cookie, csrf };
}
export type Session = Awaited<ReturnType<typeof session>>;

/** One organization, workspace, suite and pinned revision created through the API. */
export async function workspace(api: Session) {
  const organization = await api.json<{ id: string }>(
    'POST',
    '/api/v2/organizations',
    {
      scope: { kind: 'installation' },
      requestId: randomUUID(),
      name: 'Drain organization',
      slug: `drain-${randomUUID().slice(0, 8)}`,
    },
    201,
  );
  const base = `/api/v2/organizations/${organization.id}`;
  const created = await api.json<{ id: string }>(
    'POST',
    `${base}/workspaces`,
    {
      scope: { kind: 'organization', organizationId: organization.id },
      requestId: randomUUID(),
      name: 'Drain workspace',
    },
    201,
  );
  const params = { organizationId: organization.id, workspaceId: created.id };
  return { params, scope: { kind: 'workspace' as const, ...params }, base: `${base}/workspaces/${created.id}` };
}

/** Every byte the backend owns on disk except SQLite's shared-memory index, which reads touch. */
export async function persisted(opened: Opened): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const visit = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else
        files[path] = createHash('sha256')
          .update(await readFile(path))
          .digest('hex');
    }
  };
  for (const suffix of ['', '-wal', '-journal'])
    await readFile(opened.path + suffix).then(
      (bytes) => (files[opened.path + suffix] = createHash('sha256').update(bytes).digest('hex')),
      () => undefined,
    );
  await visit(opened.inputs);
  await visit(opened.control);
  return files;
}
