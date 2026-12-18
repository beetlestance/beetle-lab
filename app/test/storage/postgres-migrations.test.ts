import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workerBundle } from '../../../tools/fixtures/worker-bundles.js';
import { migrateSchemaInPlace } from '../../src/adapters/outbound/metadata-move/index.js';
import { POSTGRES_BASELINE_SCHEMA_VERSION } from '../../src/adapters/outbound/postgres/baseline/index.js';
import {
  migrationPath,
  nonTransactionalStatement,
  POSTGRES_MIGRATION_FLOOR,
  postgresMigrations,
  PostgresMigrationError,
} from '../../src/adapters/outbound/postgres/migrations.js';
import { installMetadataSchema, openSetupConnection } from '../../src/adapters/outbound/postgres/setup/index.js';
import type { PostgresConnection } from '../../src/adapters/outbound/postgres/setup/index.js';
import {
  adminClient,
  createDatabase,
  dropDatabase,
  POSTGRES_URL,
  postgresSettings,
  requirePostgresInCi,
} from '../metadata-conformance/dialects.js';
import { settingsFixture, storageFixture } from './fixture.js';

// Decision 067: every PostgreSQL migration step runs inside one transaction, so an in-place upgrade
// that fails leaves the bound schema as it was. The guard below fails on a step that cannot.

describe('PostgreSQL migration chain (decision 067)', () => {
  it('holds only statements that run inside a transaction block', () => {
    for (const step of postgresMigrations)
      expect(nonTransactionalStatement(step.sql), `migration to ${step.to}`).toBeUndefined();
  });

  it('runs without a gap from the floor to the baseline', () => {
    expect(migrationPath(POSTGRES_MIGRATION_FLOOR).map((step) => step.to)).toEqual(
      Array.from({ length: POSTGRES_BASELINE_SCHEMA_VERSION - POSTGRES_MIGRATION_FLOOR }, (_, i) => i + 55),
    );
    expect(() => migrationPath(POSTGRES_MIGRATION_FLOOR - 1)).toThrow(PostgresMigrationError);
    expect(() => migrationPath(POSTGRES_BASELINE_SCHEMA_VERSION + 1)).toThrow(PostgresMigrationError);
    expect(() => migrationPath(54, 56, [{ to: 56, sql: 'SELECT 1' }])).toThrow(PostgresMigrationError);
  });

  it('names the statements PostgreSQL refuses or cannot contain in a transaction', () => {
    const refused = [
      'CREATE INDEX CONCURRENTLY runs_name ON runs(name)',
      'DROP INDEX CONCURRENTLY runs_name',
      'REINDEX TABLE CONCURRENTLY runs',
      'VACUUM runs',
      'COMMIT',
      'BEGIN',
      'CREATE DATABASE other',
      'ALTER SYSTEM SET work_mem = 1',
      'CREATE TABLESPACE t LOCATION $$/x$$',
      "ALTER TYPE state ADD VALUE 'new'",
      'REINDEX DATABASE beetle',
      'CLUSTER',
      'DISCARD ALL',
    ];
    for (const sql of refused) expect(nonTransactionalStatement(`SELECT 1; ${sql};`), sql).toBeDefined();
    const allowed = [
      'ALTER TABLE runs ADD COLUMN probe text',
      "UPDATE runs SET note='COMMIT; VACUUM' WHERE id='x'",
      '-- VACUUM later\nCREATE INDEX runs_probe ON runs(probe)',
      'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM 1; END $$',
    ];
    for (const sql of allowed) expect(nonTransactionalStatement(sql), sql).toBeUndefined();
  });
});

requirePostgresInCi();
describe.skipIf(!POSTGRES_URL)('in-place metadata migration on PostgreSQL (decision 067)', () => {
  const storage = storageFixture();
  const installationId = settingsFixture().chain.installation.id;
  const created: string[] = [];
  let helperUrl = '';
  beforeAll(async () => {
    helperUrl = (await workerBundle('postgresHelper', join(storage.root(), 'helper'))).href;
  }, 20000);
  afterAll(async () => {
    for (const name of created) await dropDatabase(name);
  }, 30000);

  async function withConnection<T>(name: string, work: (db: PostgresConnection) => T): Promise<T> {
    const db = openSetupConnection({ helperUrl, settings: postgresSettings(name, installationId) });
    try {
      return work(db);
    } finally {
      await db.closed();
    }
  }
  async function installed(): Promise<string> {
    const name = await createDatabase(null);
    created.push(name);
    await withConnection(name, (db) => installMetadataSchema(db, installationId));
    return name;
  }
  async function state(name: string) {
    const admin = await adminClient(name);
    try {
      const columns = await admin.query(
        "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' ORDER BY 1, 2",
      );
      const meta = await admin.query('SELECT schema_version FROM beetle_meta');
      const settings = await admin.query('SELECT kind, version FROM settings ORDER BY kind');
      return { columns: columns.rows, meta: meta.rows, settings: settings.rows };
    } finally {
      await admin.end();
    }
  }

  it('runs the chain inside the transaction, and a schema at this release runs no step', async () => {
    const name = await installed();
    const before = await state(name);
    expect(await withConnection(name, (db) => migrateSchemaInPlace(db, installationId))).toEqual({
      schema: 'public',
      from: POSTGRES_BASELINE_SCHEMA_VERSION,
      to: POSTGRES_BASELINE_SCHEMA_VERSION,
      steps: 0,
    });
    expect(await state(name)).toEqual(before);

    const chain = [
      { to: POSTGRES_BASELINE_SCHEMA_VERSION + 1, sql: 'ALTER TABLE settings ADD COLUMN in_place_probe text' },
      { to: POSTGRES_BASELINE_SCHEMA_VERSION + 2, sql: "UPDATE settings SET in_place_probe='done'" },
    ];
    const target = POSTGRES_BASELINE_SCHEMA_VERSION + 2;
    const summary = await withConnection(name, (db) => migrateSchemaInPlace(db, installationId, { chain, target }));
    expect(summary).toMatchObject({ from: POSTGRES_BASELINE_SCHEMA_VERSION, to: target, steps: 2 });
    expect((await state(name)).meta).toEqual([{ schema_version: String(target) }]);
  }, 60000);

  it('rolls everything back when a step fails part way, and refuses a step outside a transaction first', async () => {
    const name = await installed();
    const before = await state(name);
    const target = POSTGRES_BASELINE_SCHEMA_VERSION + 2;
    const failing = [
      {
        to: POSTGRES_BASELINE_SCHEMA_VERSION + 1,
        sql: 'ALTER TABLE settings ADD COLUMN probe text; DELETE FROM settings',
      },
      { to: target, sql: 'SELECT 1/0' },
    ];
    const run = (chain: typeof failing) =>
      withConnection(name, (db) => migrateSchemaInPlace(db, installationId, { chain, target }));
    await expect(run(failing)).rejects.toMatchObject({ reason: 'step_failed' });
    expect(await state(name)).toEqual(before);

    const outside = [failing[0]!, { to: target, sql: 'CREATE INDEX CONCURRENTLY settings_probe ON settings(probe)' }];
    await expect(run(outside)).rejects.toMatchObject({ reason: 'non_transactional' });
    expect(await state(name)).toEqual(before);
  }, 60000);

  it('refuses a schema that holds another installation', async () => {
    const name = await installed();
    await expect(
      withConnection(name, (db) => migrateSchemaInPlace(db, '00000000-0000-4000-8000-0000000000ff')),
    ).rejects.toMatchObject({ reason: 'other_installation' });
  }, 60000);
});
