import pg from 'pg';
import type { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, it } from 'vitest';
import { workerBundle } from '../../../tools/fixtures/worker-bundles.js';
import { baselineSql } from '../../src/adapters/outbound/postgres/baseline/index.js';
import { moveToPostgres } from '../../src/adapters/outbound/metadata-move/index.js';
import { openSetupConnection } from '../../src/adapters/outbound/postgres/setup/index.js';
import type { PostgresConnectionSettings } from '../../src/adapters/outbound/postgres/bridge-protocol.js';
import { ownerLockKey } from '../../src/adapters/outbound/postgres/owner-lock.js';
import type { Metadata, MetadataOptions } from '../../src/adapters/outbound/sqlite/index.js';
import { metadataStoreSettings, urlPassword } from '../../src/bootstrap/metadata-binding.js';
import { settingsFixture, storageFixture } from '../storage/fixture.js';

/**
 * The port-level conformance suite runs every case on each metadata dialect (plan P5): SQLite
 * always, Postgres when BEETLE_TEST_POSTGRES_URL names a PostgreSQL 19 server whose user may create
 * databases (`postgres://user:password@host:port/postgres?sslmode=disable`). Each opened store gets
 * its own database with the baseline, dropped after the file. With CI_POSTGRES=1 a missing URL
 * fails the run instead of skipping Postgres, as CI_STORES=1 does for the S3 server.
 */
export const POSTGRES_URL = process.env.BEETLE_TEST_POSTGRES_URL || undefined;
export type Dialect = 'sqlite' | 'postgres';
export const DIALECTS: readonly Dialect[] = POSTGRES_URL ? ['sqlite', 'postgres'] : ['sqlite'];

/** Fails the file when CI promised a Postgres server and did not start one. */
export function requirePostgresInCi(): void {
  if (process.env.CI_POSTGRES === '1' && !POSTGRES_URL) {
    it('requires BEETLE_TEST_POSTGRES_URL when CI_POSTGRES=1', () => {
      throw new Error('CI_POSTGRES=1 but BEETLE_TEST_POSTGRES_URL is not set: no Postgres service was started');
    });
  }
}

/** The connection settings for one database on the test server, through the production parser. */
export function postgresSettings(database: string, installationId: string): PostgresConnectionSettings {
  const environment = { BEETLE_DATABASE_URL: POSTGRES_URL! };
  const parsed = metadataStoreSettings(environment)!;
  const password = urlPassword(environment);
  return {
    host: parsed.host,
    port: parsed.port,
    database,
    user: parsed.user,
    ...(password === undefined ? {} : { password }),
    sslMode: parsed.sslMode,
    applicationName: 'beetle-conformance',
    statementTimeoutMs: 4000,
    connectTimeoutMs: 4000,
    lockKey: ownerLockKey(installationId),
  };
}

/** A client on the server's maintenance database, for creating and dropping test databases. */
export async function adminClient(database?: string): Promise<Client> {
  const settings = postgresSettings(database ?? metadataStoreSettings({ BEETLE_DATABASE_URL: POSTGRES_URL! })!.database, '');
  const client = new pg.Client({
    host: settings.host,
    port: settings.port,
    user: settings.user,
    database: settings.database,
    ...(settings.password === undefined ? {} : { password: settings.password }),
    ssl: false,
  });
  await client.connect();
  return client;
}

let databases = 0;
/** A fresh database with the baseline applied; `extra` runs after it (for refusal cases). `null`: left empty. */
export async function createDatabase(extra: string | null = ''): Promise<string> {
  const name = `beetle_conformance_${process.pid}_${Date.now().toString(36)}_${++databases}`;
  const admin = await adminClient();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  if (extra === null) return name;
  const client = await adminClient(name);
  try {
    await client.query(baselineSql() + extra);
  } finally {
    await client.end();
  }
  return name;
}

export async function dropDatabase(name: string): Promise<void> {
  const admin = await adminClient();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}

/**
 * `storageFixture` for one dialect. A path names one store: on Postgres, opening the same path
 * again reopens the same database (a restart), so receipt replay across restarts is covered too.
 */
export function dialectFixture(dialect: Dialect) {
  const storage = storageFixture();
  const named = new Map<string, string>();
  let helperUrl = '';
  beforeAll(async () => {
    if (dialect === 'postgres') helperUrl = (await workerBundle('postgresHelper', join(storage.root(), 'worker'))).href;
  }, 20000);
  afterAll(async () => {
    for (const name of named.values()) await dropDatabase(name);
  }, 30000);
  async function postgres(path: string, installationId: string): Promise<Partial<MetadataOptions>> {
    let database = named.get(path);
    if (!database) {
      database = await createDatabase();
      named.set(path, database);
    }
    return { postgres: { helperUrl, settings: postgresSettings(database, installationId) } };
  }
  async function open(path = storage.path(), options: Partial<MetadataOptions> = {}): Promise<Metadata> {
    if (dialect === 'sqlite') return storage.open(path, options);
    const installation = options.installation ?? settingsFixture().chain.installation;
    return storage.open(path, { ...(await postgres(path, installation.id)), ...options });
  }
  /**
   * Plan P7: a store a test seeded natively as a SQLite file (finished runs, outputs, retention
   * snapshots) becomes, on Postgres, a fresh database filled by the real metadata move; `open(path)`
   * then opens that database. On SQLite the file is used as it is.
   */
  async function adopt(path: string, installationId: string): Promise<void> {
    if (dialect === 'sqlite') return;
    const database = await createDatabase(null);
    named.set(path, database);
    const source = new DatabaseSync(path, { readOnly: true });
    const target = openSetupConnection({ helperUrl, settings: postgresSettings(database, installationId) });
    try {
      moveToPostgres(source, target, { installationId, operationId: randomUUID() });
    } finally {
      source.close();
      await target.closed();
    }
  }
  return { ...storage, open, adopt, dialect, helperUrl: () => helperUrl };
}
