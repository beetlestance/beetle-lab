import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MetadataSetup } from '../types.js';
import { composeMetadata } from '../compose/metadata.js';
import { postgresLocation, upgradeSchemaName } from '../../../app/src/bootstrap/metadata-store.js';
import type { MetadataStoreBinding } from '../../../app/src/bootstrap/metadata-store.js';
import { openMetadata } from '../../../app/src/adapters/outbound/sqlite/index.js';
import type { MoveSide } from '../../../app/src/adapters/outbound/metadata-move/index.js';
import {
  adminClient,
  dropDatabase,
  emptyDatabase,
  installationOptions,
  populate,
  POSTGRES_URL,
  requirePostgresInCi,
  scope,
  workerBundle,
} from '../../../app/test/storage/metadata-move-fixture.js';
import { changeInstalledCapacity } from '../capacity/index.js';
import { code, prepared, setup } from './upgrade-fixture.js';
import type { Setup } from './upgrade-fixture.js';

// Plan P7: `setup upgrade` of an installation whose metadata is in PostgreSQL 19, by schema copy.
// Real database (BEETLE_TEST_POSTGRES_URL; CI_POSTGRES=1 fails without it), synthetic data, the
// fake candidate of the other upgrade tests, which opens the bound copy through the backend worker.
let bundle = '';
let worker: URL;
const databases: string[] = [];
const roles: string[] = [];
beforeAll(async () => {
  bundle = await realpath(await mkdtemp(join(tmpdir(), 'beetle-p7-bundle-')));
  worker = await workerBundle('metadata', bundle);
  if (POSTGRES_URL) await workerBundle('postgresHelper', bundle);
}, 30000);
afterAll(async () => {
  for (const name of databases) await dropDatabase(name);
  if (roles.length) {
    const admin = await adminClient();
    for (const role of roles) await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  }
  await rm(bundle, { recursive: true, force: true });
}, 30000);

function databaseUrl(name: string, user?: { name: string; password: string }): string {
  const url = new URL(POSTGRES_URL!);
  url.pathname = `/${name}`;
  if (user) {
    url.username = user.name;
    url.password = user.password;
  }
  return url.href;
}
const metadataFor = (url: string): MetadataSetup => composeMetadata({ BEETLE_DATABASE_URL: url }, worker)!;
async function database(): Promise<string> {
  const name = await emptyDatabase('beetle_p7');
  databases.push(name);
  return name;
}
async function schemas(name: string): Promise<string[]> {
  const admin = await adminClient(name);
  try {
    const result = await admin.query("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'beetle%' ORDER BY 1");
    return (result.rows as { nspname: string }[]).map((row) => row.nspname);
  } finally {
    await admin.end();
  }
}

/** The backend's own worker on whatever the selector binds now, as the candidate would open it. */
async function serving<T>(
  e: Setup,
  url: string,
  read: (metadata: Awaited<ReturnType<typeof openMetadata>>) => Promise<T>,
  options: Record<string, unknown> = installationOptions(e.installed.installationId),
) {
  const binding = (await e.selector()).stores.metadata as MetadataStoreBinding;
  const environment = { BEETLE_DATABASE_URL: url };
  const settings = metadataFor(url).settings;
  const postgres = await postgresLocation(environment, { binding, settings }, new URL('./postgres-helper.js', worker));
  const metadata = await openMetadata({
    path: join(e.installed.paths.backendData, 'metadata.sqlite'),
    workerUrl: worker,
    ...(options as ReturnType<typeof installationOptions>),
    postgres,
  });
  try {
    return await read(metadata);
  } finally {
    await metadata.close();
  }
}
async function populated(url: string): Promise<Setup> {
  const e = await setup({ metadata: metadataFor(url) });
  await serving(e, url, (metadata) => populate(metadata, { run: false }));
  return e;
}
const folderName = (e: Setup, url: string) =>
  serving(e, url, async (metadata) => (await metadata.get({ kind: 'folder', scope, id: folderId })).name);
const folderId = '00000000-0000-4000-8000-000000000041';

requirePostgresInCi();
describe.skipIf(!POSTGRES_URL)('upgrade with PostgreSQL metadata (plan P7)', () => {
  it('copies into beetle_<operation>, binds the copy after it verified, activates and keeps the source', async () => {
    const name = await database();
    const url = databaseUrl(name);
    const e = await populated(url);
    const before = await folderName(e, url);
    let served: string | undefined;
    e.candidate.start = async () => {
      served = await folderName(e, url);
    };
    const result = await prepared(e);
    expect(result).toMatchObject({
      status: 'awaiting_activation',
      steps: ['configuration', 'journal', 'metadata', 'health'],
    });
    const target = upgradeSchemaName(result.operationId!);
    expect((await e.selector()).stores.metadata).toMatchObject({ database: name, schema: target });
    expect(served).toBe(before);
    expect(await schemas(name)).toEqual([target]);
    expect(await e.run('activate')).toMatchObject({ status: 'activated' });
    // The source schema is the operator's and stays; the next upgrade copies from the bound one.
    const admin = await adminClient(name);
    const kept = await admin.query('SELECT count(*)::int AS n FROM public.folders');
    await admin.end();
    expect((kept.rows[0] as { n: number }).n).toBeGreaterThan(0);
  }, 120000);

  it('rolls back to the untouched source when the health check fails, and the next upgrade drops that copy', async () => {
    const name = await database();
    const url = databaseUrl(name);
    const e = await populated(url);
    e.candidate.round = (base) => ({ ...base, capabilities: { status: 503, body: null } });
    expect(await code(prepared(e))).toBe('upgrade_blocked:health_check,capabilities_unavailable');
    const failed = await e.run('status');
    expect(failed.status).toBe('rolled_back');
    const stale = upgradeSchemaName(failed.operationId!);
    expect((await e.selector()).stores.metadata.schema).toBeUndefined();
    expect(await schemas(name)).toEqual([stale]);
    expect(await folderName(e, url)).toBe('Credit cards');

    delete e.candidate.round;
    const next = await e.run('prepare');
    expect(next.status).toBe('awaiting_activation');
    expect(await schemas(name)).toEqual([upgradeSchemaName(next.operationId!)]);
  }, 120000);

  it('resumes after the copy committed, and records recovery_required when a copy does not verify', async () => {
    const name = await database();
    const url = databaseUrl(name);
    const e = await populated(url);
    e.movePins();
    const crash = {
      step: (step: string) => {
        if (step === 'copied') throw new Error('crash after the copy');
      },
    };
    await expect(e.run('prepare', { metadataSeam: crash })).rejects.toThrow('crash after the copy');
    expect((await e.selector()).stores.metadata.schema).toBeUndefined();
    const resumed = await e.run('prepare');
    expect(resumed.status).toBe('awaiting_activation');
    expect((await e.selector()).stores.metadata.schema).toBe(upgradeSchemaName(resumed.operationId!));

    const other = await database();
    const otherUrl = databaseUrl(other);
    const f = await populated(otherUrl);
    f.movePins();
    const corrupt = {
      copy: { beforeVerify: (side: MoveSide) => side.run("UPDATE folders SET name='Tampered' WHERE name='Refunds'") },
    };
    expect(await code(f.run('prepare', { metadataSeam: corrupt }))).toBe('recovery_required');
    expect((await f.selector()).stores.metadata.schema).toBeUndefined();
    expect(await schemas(other)).toEqual([]);
  }, 120000);

  it('refuses store_privileges before writing anything when the user may not create a schema', async () => {
    const name = await database();
    const role = { name: `beetle_p7_${process.pid}`, password: 'synthetic-p7-password' };
    roles.push(role.name);
    const admin = await adminClient(name);
    await admin.query(`CREATE ROLE ${role.name} LOGIN PASSWORD '${role.password}'`);
    await admin.query(`GRANT CREATE ON SCHEMA public TO ${role.name}`);
    await admin.end();
    const url = databaseUrl(name, role);
    const e = await populated(url);
    e.movePins();
    const selector = await readFile(join(e.root, 'config/configuration-state.json'));
    expect(await code(e.run('prepare'))).toBe('upgrade_blocked:store_privileges');
    expect(await readFile(join(e.root, 'config/configuration-state.json'))).toEqual(selector);
    expect(await e.run('status')).toMatchObject({ status: 'none' });

    const grant = await adminClient(name);
    await grant.query(`GRANT CREATE ON DATABASE ${name} TO ${role.name}`);
    await grant.end();
    expect((await e.run('prepare')).status).toBe('awaiting_activation');
    const cleanup = await adminClient(name);
    await cleanup.query(`DROP OWNED BY ${role.name} CASCADE`);
    await cleanup.end();
  }, 120000);

  it('changes capacity in the bound schema, after an upgrade too, and replays the committed change', async () => {
    const name = await database();
    const url = databaseUrl(name);
    const e = await setup({ metadata: metadataFor(url) });
    // The backend's first start with the installation's own record writes its settings row.
    const installation = JSON.parse(await readFile(e.installed.paths.installation, 'utf8'));
    await serving(e, url, async () => undefined, { installation, runtime: null });
    const settings = async (schema: string) => {
      const admin = await adminClient(name);
      try {
        const result = await admin.query(
          `SELECT version, value_json FROM ${schema}.settings WHERE kind='installation'`,
        );
        const row = result.rows[0] as { version: string; value_json: string };
        return {
          version: Number(row.version),
          memory: JSON.parse(row.value_json).perRunCeilings.memoryBytes as number,
        };
      } finally {
        await admin.end();
      }
    };
    const increase = { resource: 'memory' as const, bytes: 1073741824 };
    const change = { request: e.request, operationId: '00000000-0000-4000-8000-0000000000c1', increase };
    expect(await changeInstalledCapacity(change, e.context())).toMatchObject({ status: 'changed' });
    expect(await settings('public')).toEqual({ version: 2, memory: 1073741824 });
    expect(await changeInstalledCapacity(change, e.context())).toMatchObject({ status: 'unchanged' });

    const upgraded = await prepared(e);
    await e.run('activate');
    const schema = upgradeSchemaName(upgraded.operationId!);
    const more = {
      ...change,
      operationId: '00000000-0000-4000-8000-0000000000c2',
      increase: { ...increase, bytes: 2147483648 },
    };
    expect(await changeInstalledCapacity(more, e.context())).toMatchObject({ status: 'changed' });
    expect(await settings(schema)).toEqual({ version: 3, memory: 2147483648 });
    expect(await settings('public')).toEqual({ version: 2, memory: 1073741824 });
  }, 120000);
});
