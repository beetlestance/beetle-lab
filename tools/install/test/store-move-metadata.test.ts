import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fixture } from './fixtures.js';
import { provisionFreshInstallation } from '../index.js';
import { ProvisionError } from '../types.js';
import type { MetadataSetup, ProvisionContext } from '../types.js';
import { configurationStatePath } from '../src/configuration.js';
import { installedRequest } from '../src/installed-request.js';
import { composeMetadata, reportMetadataStore } from '../compose/metadata.js';
import { moveMetadataStore } from '../store-move/metadata.js';
import type { MetadataMoveSeam } from '../store-move/metadata.js';
import { readMetadataMoveRecord } from '../store-move/metadata-record.js';
import { keptPath } from '../store-move/metadata-files.js';
import { refuseUnreachableStore } from '../upgrade/store.js';
import { preflightMetadataStore } from '../upgrade/metadata-schema.js';
import { capture } from '../src/capture.js';
import type { Receipt } from '../src/receipt.js';
import { openMetadata } from '../../../app/src/adapters/outbound/sqlite/index.js';
import { MOVE_TABLES } from '../../../app/src/adapters/outbound/metadata-move/index.js';
import type { DockerReply, DockerRequest } from '../../../agent/src/backends/docker/index.js';
import {
  adminClient,
  dropDatabase,
  emptyDatabase,
  installationOptions,
  objectCount,
  populate,
  POSTGRES_URL,
  requirePostgresInCi,
  workerBundle,
} from '../../../app/test/storage/metadata-move-fixture.js';

// Plan P6: fresh setup with PostgreSQL metadata and `setup store move metadata`, against a real
// PostgreSQL 19 (BEETLE_TEST_POSTGRES_URL; CI_POSTGRES=1 fails without it) and synthetic data.
const f = fixture();
const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const ops = { first: id(0xb1), second: id(0xb2), third: id(0xb3), fourth: id(0xb4) };
let bundle = '';
let worker: URL;
const scratch: string[] = [];
const databases: string[] = [];
beforeAll(async () => {
  bundle = await realpath(await mkdtemp(join(tmpdir(), 'beetle-p6-bundle-')));
  worker = await workerBundle('metadata', bundle);
  if (POSTGRES_URL) await workerBundle('postgresHelper', bundle);
}, 30000);
afterAll(async () => {
  for (const name of databases) await dropDatabase(name);
  await Promise.all([bundle, ...scratch].map((path) => rm(path, { recursive: true, force: true })));
}, 30000);

/** BEETLE_DATABASE_* for one database on the test server, through Compose's own reader. */
function databaseUrl(name: string, base = POSTGRES_URL!): string {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.href;
}
const metadataFor = (url: string): MetadataSetup => composeMetadata({ BEETLE_DATABASE_URL: url }, worker)!;
async function database(): Promise<string> {
  const name = await emptyDatabase('beetle_p6');
  databases.push(name);
  return name;
}

async function installation(options: { metadata?: MetadataSetup } = {}) {
  const e = await f.setup();
  const installed = await provisionFreshInstallation(e.request, {
    ...e.context,
    ...(options.metadata ? { metadata: options.metadata } : {}),
  });
  const home = await realpath(await mkdtemp(join(tmpdir(), 'beetle-p6-home-')));
  scratch.push(home);
  const docker = {
    async request(input: DockerRequest): Promise<DockerReply> {
      if (input.path.startsWith('/v1.47/containers/json?')) return { ok: true, status: 200, body: [] };
      if (input.path.startsWith('/v1.47/containers/')) return { ok: true, status: 404, body: null };
      return e.context.docker.request(input);
    },
  };
  const context = (metadata: MetadataSetup | null): ProvisionContext => ({
    ...e.context,
    docker,
    metadata,
    deadline: performance.now() + 60_000,
  });
  const move = (to: 'external' | 'local', operationId: string, metadata: MetadataSetup | null, seam?: MetadataMoveSeam) =>
    moveMetadataStore(
      {
        request: e.request,
        to,
        operationId,
        metadata,
        recordDirectory: join(home, 'store-move'),
        upgradeDirectory: join(home, 'upgrade'),
        ...(seam ? { seam } : {}),
      },
      context(metadata),
    );
  const backendData = installed.paths.backendData;
  const opened = { path: join(installed.paths.backendData, 'metadata.sqlite'), workerUrl: worker, ...installationOptions(installed.installationId) };
  return {
    ...e,
    installed,
    home,
    backendData,
    move,
    context,
    record: () => readMetadataMoveRecord(join(home, 'store-move')),
    selector: async () => JSON.parse(await readFile(configurationStatePath(e.root), 'utf8')) as Receipt,
    /** The backend's own SQLite metadata, populated with synthetic rows. */
    populate: async (options: { run?: boolean } = {}) => {
      const metadata = await openMetadata(opened);
      await populate(metadata, options);
      await metadata.close();
    },
    /** Rows of a table in the local metadata file, read directly. */
    count: (table: string) => {
      const db = new DatabaseSync(join(backendData, 'metadata.sqlite'), { readOnly: true });
      try {
        return Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
      } finally {
        db.close();
      }
    },
  };
}
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: unknown) =>
      error instanceof ProvisionError ? `${error.code}${'items' in error ? `:${String(error.items)}` : ''}` : String(error),
  );
/** The schema number and the marker row setup left in the database. */
async function installedIn(name: string) {
  const db = await adminClient(name);
  try {
    const schema = (await db.query('SELECT schema_version FROM beetle_meta WHERE id=1')).rows[0] as { schema_version: string };
    const marker = (await db.query('SELECT installation_id FROM beetle_installation WHERE id=1')).rows[0] as { installation_id: string };
    return { schema: Number(schema.schema_version), installationId: marker.installation_id };
  } finally {
    await db.end();
  }
}
const exists = (path: string) => stat(path).then(() => true, () => false);

describe('metadata store move refusals before any connection', () => {
  it('needs BEETLE_DATABASE_* to move out and a Postgres binding to move back', async () => {
    const e = await installation();
    expect(await code(e.move('external', ops.first, null))).toBe('invalid_input');
    const nowhere = metadataFor('postgres://beetle@db.example.invalid/lab');
    expect(await code(e.move('local', ops.first, nowhere))).toBe('conflict');
    expect(await e.record()).toBeUndefined();
  });

  it('refuses BEETLE_DATABASE_URL on a SQLite installation, and an upgrade while the bound database does not answer', async () => {
    const e = await installation();
    const nowhere = metadataFor('postgres://beetle@db.example.invalid/lab');
    expect(await code(installedRequest(e.request, e.context(nowhere)))).toBe('binding_changed:metadata_store');
    const receipt = await e.selector();
    const bound = { ...receipt, stores: { metadata: { kind: 'postgres' as const, host: 'db.example.invalid', port: 5432, database: 'lab', installationId: receipt.installationId } } };
    // Plan P7: the S3 preflight has nothing to read; the PostgreSQL one cannot reach the database.
    expect(await code(refuseUnreachableStore(bound, performance.now() + 1000))).toBe('resolved');
    const within = (metadata: MetadataSetup | null) => capture(e.request, { ...e.context(metadata), deadline: performance.now() + 20_000 });
    expect(await code(preflightMetadataStore(within(nowhere), bound))).toBe('upgrade_blocked:store_unreachable');
    expect(await code(preflightMetadataStore(within(null), bound))).toBe('binding_changed:metadata_store');
  });
});

requirePostgresInCi();
describe.skipIf(!POSTGRES_URL)('PostgreSQL metadata through setup (plan P6)', () => {
  it('sets up fresh on an empty database: binding, marker row and baseline, or nothing', async () => {
    const name = await database();
    const metadata = metadataFor(databaseUrl(name));
    const e = await installation({ metadata });
    expect((await e.selector()).stores).toEqual({
      metadata: { kind: 'postgres', host: metadata.settings.host, port: metadata.settings.port, database: name, installationId: e.installed.installationId },
    });
    expect(e.installed.metadataStore).toMatchObject({ kind: 'postgres', roundTrip: { samples: 20, limitMs: 1 }, tlsOptOut: true });
    expect(await installedIn(name)).toEqual({ schema: 54, installationId: e.installed.installationId });
    expect(await code(installedRequest(e.request, e.context(metadata)))).toBe('resolved');
    expect(await code(installedRequest(e.request, e.context(null)))).toBe('binding_changed:metadata_store');

    const other = await f.setup();
    expect(await code(provisionFreshInstallation(other.request, { ...other.context, metadata }))).toBe('conflict');
    expect(await exists(join(other.root, 'installation.json'))).toBe(false);
    const filled = await database();
    const occupied = metadataFor(databaseUrl(filled));
    const db = await adminClient(filled);
    await db.query('CREATE TABLE operator_table (id integer)');
    await db.end();
    expect(await code(provisionFreshInstallation(other.request, { ...other.context, metadata: occupied }))).toBe('conflict');
  }, 60000);

  it('warns, and does not refuse, when the round trip is above 1 ms', async () => {
    const proxy = await delayProxy(new URL(POSTGRES_URL!), 2);
    try {
      const name = await database();
      const slowUrl = new URL(databaseUrl(name));
      slowUrl.host = `127.0.0.1:${proxy.port}`;
      const e = await installation({ metadata: metadataFor(slowUrl.href) });
      expect(e.installed.metadataStore?.slow).toBe(true);
      expect(e.installed.metadataStore?.roundTrip.medianMs).toBeGreaterThan(1);
      expect(await installedIn(name)).toMatchObject({ schema: 54 });
    } finally {
      proxy.child.kill();
    }
  }, 60000);

  it('moves SQLite → Postgres → SQLite, switching the binding only after each copy verified', async () => {
    const e = await installation();
    await e.populate({ run: false });
    const name = await database();
    const metadata = metadataFor(databaseUrl(name));
    const out = await e.move('external', ops.first, metadata);
    expect(out).toMatchObject({ status: 'moved', to: 'external', tables: MOVE_TABLES.length });
    expect(out.rows).toBeGreaterThan(20);
    expect(out.metadataStore).toMatchObject({ kind: 'postgres', roundTrip: { samples: 20, limitMs: 1 } });
    expect((await e.selector()).stores?.metadata).toMatchObject({ database: name, installationId: e.installed.installationId });
    expect(await exists(join(e.backendData, 'metadata.sqlite'))).toBe(false);
    expect(await exists(keptPath(e.backendData, ops.first))).toBe(true);
    expect(await e.record()).toMatchObject({ state: 'switched', rows: out.rows });
    expect((await e.move('external', ops.first, metadata)).status).toBe('unchanged');
    expect(await code(installedRequest(e.request, e.context(null)))).toBe('binding_changed:metadata_store');

    // Back with the real cold inspection, read through setup's read-only Postgres session.
    const back = await e.move('local', ops.second, metadata);
    expect(back).toMatchObject({ status: 'moved', to: 'local', tables: MOVE_TABLES.length, rows: out.rows });
    expect((await e.selector()).stores).toBeUndefined();
    expect((await stat(join(e.backendData, 'metadata.sqlite'))).mode & 0o777).toBe(0o600);
    expect(e.count('folders')).toBe(4);
    expect(e.count('history_name_grams')).toBeGreaterThan(0);
    expect(await code(installedRequest(e.request, e.context(null)))).toBe('resolved');
  }, 90000);

  it('records failed and leaves the binding when the target is not empty or a copy does not verify', async () => {
    const e = await installation();
    await e.populate();
    const name = await database();
    const metadata = metadataFor(databaseUrl(name));
    const corrupt: MetadataMoveSeam = {
      inspect: () => [],
      copy: { beforeVerify: (target) => target.run("UPDATE folders SET name='Tampered' WHERE name='Refunds'") },
    };
    expect(await code(e.move('external', ops.first, metadata, corrupt))).toBe('recovery_required');
    expect(await e.record()).toMatchObject({ state: 'failed', digest: null });
    expect((await e.selector()).stores).toBeUndefined();
    expect(await objectCount(name)).toBe(0);
    expect(await exists(join(e.backendData, 'metadata.sqlite'))).toBe(true);

    const db = await adminClient(name);
    await db.query('CREATE TABLE operator_table (id integer)');
    await db.end();
    expect(await code(e.move('external', ops.second, metadata, { inspect: () => [] }))).toBe('conflict');
    expect(await e.record()).toMatchObject({ operationId: ops.second, state: 'failed' });
    expect((await e.selector()).stores).toBeUndefined();
  }, 60000);

  it('resumes a move that stopped after the copy, after the rename, and after placing the file', async () => {
    const e = await installation();
    await e.populate();
    const name = await database();
    const metadata = metadataFor(databaseUrl(name));
    const quiet = { inspect: () => [] };
    const crash = (at: string): MetadataMoveSeam => ({ ...quiet, step: (step) => { if (step === at) throw new Error(`crash after ${step}`); } });
    expect(await code(e.move('external', ops.first, metadata, crash('copied')))).toContain('crash after copied');
    expect(await e.record()).toMatchObject({ state: 'copying' });
    expect(await code(e.move('external', ops.second, metadata, quiet))).toBe('store_move_required');
    expect(await code(e.move('external', ops.first, metadata, crash('renamed')))).toContain('crash after renamed');
    expect(await e.record()).toMatchObject({ state: 'switching' });
    expect(await exists(join(e.backendData, 'metadata.sqlite'))).toBe(true);
    expect((await e.move('external', ops.first, metadata, quiet)).status).toBe('moved');
    expect(await exists(join(e.backendData, 'metadata.sqlite'))).toBe(false);

    // The cold inspection reads the bound Postgres metadata: its queued run blocks the move back.
    expect(await code(e.move('local', ops.third, metadata))).toBe('move_blocked:runs,dispatch_outbox');
    expect(await code(e.move('local', ops.third, metadata, crash('placed')))).toContain('crash after placed');
    expect((await e.selector()).stores?.metadata).toBeDefined();
    expect((await e.move('local', ops.third, metadata, quiet)).status).toBe('moved');
    expect((await e.selector()).stores).toBeUndefined();
    expect(e.count('runs')).toBe(1);
  }, 90000);

  it('refuses a move back from a database the environment does not name', async () => {
    const e = await installation();
    await e.populate({ run: false });
    const name = await database();
    await e.move('external', ops.first, metadataFor(databaseUrl(name)));
    const elsewhere = metadataFor(databaseUrl(`${name}_other`));
    expect(await code(e.move('local', ops.second, elsewhere))).toBe('binding_changed:metadata_store');
    expect(await code(e.move('local', ops.second, null))).toBe('binding_changed:metadata_store');
    await writeFile(join(e.backendData, 'metadata.sqlite'), 'stale');
    expect(await code(e.move('local', ops.second, metadataFor(databaseUrl(name))))).toBe('conflict');
  }, 60000);
});

/** A TCP proxy in a child process (setup's statements block this thread) that delays each chunk. */
async function delayProxy(target: URL, delayMs: number): Promise<{ port: number; child: ChildProcess }> {
  const script = `
const net = require('node:net');
const [host, port, delay] = process.argv.slice(1);
const later = (fn) => setTimeout(fn, Number(delay));
net.createServer((client) => {
  const upstream = net.connect(Number(port), host);
  client.on('data', (chunk) => later(() => upstream.write(chunk)));
  upstream.on('data', (chunk) => later(() => client.write(chunk)));
  const close = () => { client.destroy(); upstream.destroy(); };
  client.on('close', close); upstream.on('close', close); client.on('error', close); upstream.on('error', close);
}).listen(0, '127.0.0.1', function () { process.stdout.write(String(this.address().port) + '\\n'); });`;
  const child = spawn(process.execPath, ['-e', script, target.hostname, target.port || '5432', String(delayMs)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const port = await new Promise<number>((resolve, reject) => {
    child.stdout!.once('data', (data: Buffer) => resolve(Number(String(data).trim())));
    child.once('error', reject);
  });
  return { port, child };
}

describe('setup output for a PostgreSQL metadata store', () => {
  const report = (slow: boolean, tlsOptOut: boolean) =>
    ({ kind: 'postgres', roundTrip: { medianMs: slow ? 3.2 : 0.4, maxMs: 5, samples: 20, limitMs: 1 }, slow, tlsOptOut }) as const;
  it('warns above the supported round trip and on a TLS opt-out, naming the limit and never a setting', () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => written.push(String(chunk)) > 0);
    try {
      reportMetadataStore(report(false, false));
      expect(written).toEqual([]);
      reportMetadataStore(report(true, true));
    } finally {
      spy.mockRestore();
    }
    expect(written[0]).toMatch(/^metadata_store_slow\nThe PostgreSQL round trip measured 3\.2 ms \(median of 20\); the supported limit is 1 ms\./);
    expect(written[1]).toMatch(/^metadata_store_tls\n/);
    expect(written.join('')).not.toContain('db.example');
  });
});
