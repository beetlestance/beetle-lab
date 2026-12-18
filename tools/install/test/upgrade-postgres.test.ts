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

// Plan P7: `setup upgrade` of an installation whose metadata is in PostgreSQL 19, by schema copy, or
// in place without CREATE (decision 067).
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
/** A login role that may create tables in `public` but not a schema in the database. */
async function limitedRole(name: string, suffix: string): Promise<{ name: string; password: string }> {
  const role = { name: `beetle_p7_${suffix}_${process.pid}`, password: 'synthetic-p7-password' };
  roles.push(role.name);
  await admin(name, `CREATE ROLE ${role.name} LOGIN PASSWORD '${role.password}'`);
  await admin(name, `GRANT CREATE ON SCHEMA public TO ${role.name}`);
  return role;
}
async function admin(name: string, sql: string): Promise<void> {
  const client = await adminClient(name);
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}
/** Every column of the bound schema, its number and the folders' rows, read as the administrator. */
async function schemaState(name: string, schema = 'public') {
  const client = await adminClient(name);
  try {
    const columns = await client.query(
      'SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema=$1 ORDER BY 1, 2',
      [schema],
    );
    const version = await client.query(`SELECT schema_version FROM ${schema}.beetle_meta`);
    const folders = await client.query(`SELECT * FROM ${schema}.folders ORDER BY id`);
    return { columns: columns.rows, version: version.rows, folders: folders.rows };
  } finally {
    await client.end();
  }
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
      metadataPath: 'schema_copy',
      metadataRollback: 'automatic',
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
    expect(failed).toMatchObject({ status: 'rolled_back', metadataRollback: 'automatic' });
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

  it('without CREATE migrates the bound schema in place, and a rollback cannot return the metadata', async () => {
    const name = await database();
    const url = databaseUrl(name, await limitedRole(name, 'ok'));
    const e = await populated(url);
    const before = await schemaState(name);
    let served: string | undefined;
    e.candidate.start = async () => {
      served = await folderName(e, url);
    };
    const result = await prepared(e);
    expect(result).toMatchObject({
      status: 'awaiting_activation',
      steps: ['configuration', 'journal', 'metadata', 'health'],
      metadataPath: 'in_place',
      metadataRollback: 'operator_backup',
    });
    // The binding stays on the schema it named; nothing was copied and no schema was created.
    expect((await e.selector()).stores.metadata.schema).toBeUndefined();
    expect(await schemas(name)).toEqual([]);
    expect(served).toBe('Credit cards');
    expect(await schemaState(name)).toEqual(before);
    expect(await e.run('status')).toMatchObject({ metadataPath: 'in_place', metadataRollback: 'operator_backup' });

    const back = await e.run('rollback');
    expect(back).toMatchObject({
      status: 'rolled_back',
      metadataPath: 'in_place',
      metadataRollback: 'operator_backup',
    });
    expect(await e.run('status')).toMatchObject({ status: 'rolled_back', metadataRollback: 'operator_backup' });

    // Granted CREATE, the next upgrade copies again and its rollback is automatic.
    await admin(name, `GRANT CREATE ON DATABASE ${name} TO ${roles.at(-1)}`);
    const next = await e.run('prepare');
    expect(next).toMatchObject({
      status: 'awaiting_activation',
      metadataPath: 'schema_copy',
      metadataRollback: 'automatic',
    });
    expect(await schemas(name)).toEqual([upgradeSchemaName(next.operationId!)]);
    await admin(name, `DROP OWNED BY ${roles.at(-1)} CASCADE`);
  }, 120000);

  it('the backend reports in advance the metadata path the upgrade then takes (decision 071)', async () => {
    const name = await database();
    const url = databaseUrl(name, await limitedRole(name, 'pre'));
    const e = await populated(url);
    const path = () => serving(e, url, (metadata) => metadata.installationStatus.metadataUpgradePath!());
    const before = await schemaState(name);
    expect(await path()).toEqual({ path: 'in_place' });
    await admin(name, `GRANT CREATE ON DATABASE ${name} TO ${roles.at(-1)}`);
    expect(await path()).toEqual({ path: 'schema_copy' });
    // Asking wrote nothing and created no schema.
    expect(await schemaState(name)).toEqual(before);
    expect(await schemas(name)).toEqual([]);
    expect(await prepared(e)).toMatchObject({ status: 'awaiting_activation', metadataPath: 'schema_copy' });
    await admin(name, `DROP OWNED BY ${roles.at(-1)} CASCADE`);
  }, 120000);

  it('a migration that fails part way leaves the bound schema exactly as it was', async () => {
    const name = await database();
    const url = databaseUrl(name, await limitedRole(name, 'fail'));
    const e = await populated(url);
    const before = await schemaState(name);
    e.movePins();
    // Two synthetic steps on the bound schema: the first changes it, the second fails.
    const chain = [
      { to: 55, sql: "ALTER TABLE folders ADD COLUMN in_place_probe text; UPDATE folders SET name='Migrated'" },
      { to: 56, sql: 'SELECT 1/0' },
    ];
    const metadataSeam = { inPlace: { chain, target: 56 } };
    expect(await code(e.run('prepare', { metadataSeam }))).toBe('recovery_required');
    expect(await schemaState(name)).toEqual(before);
    expect(await folderName(e, url)).toBe('Credit cards');
    expect(await e.run('status')).toMatchObject({
      status: 'applying',
      metadataPath: 'in_place',
      metadataRollback: 'operator_backup',
    });
    expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', metadataRollback: 'operator_backup' });
    expect(await schemaState(name)).toEqual(before);
    await admin(name, `DROP OWNED BY ${roles.at(-1)} CASCADE`);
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
