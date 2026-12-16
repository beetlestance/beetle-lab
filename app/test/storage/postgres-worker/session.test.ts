import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PostgresConnectionSettings } from '../../../src/adapters/outbound/postgres/bridge-protocol.js';
import type { PostgresConnection } from '../../../src/adapters/outbound/postgres/connection.js';
import { openPostgresMetadata } from '../../../src/adapters/outbound/postgres/worker.js';
import { workerBundle } from '../../../../tools/fixtures/worker-bundles.js';
import { POSTGRES_URL, adminClient, createDatabase, dropDatabase, postgresSettings, requirePostgresInCi } from '../../metadata-conformance/dialects.js';

/** The real helper against a PostgreSQL 19 server: the lock, the schema check, timeouts and reconnects. */
requirePostgresInCi();
describe.skipIf(!POSTGRES_URL)('the Postgres metadata session', () => {
  let root = '';
  let helperUrl: URL;
  let database = '';
  const opened: PostgresConnection[] = [];
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'beetle-pg-session-'));
    helperUrl = await workerBundle('postgresHelper', join(root, 'bundle'));
    database = await createDatabase();
  }, 30000);
  afterEach(async () => {
    await Promise.all(opened.splice(0).map((connection) => connection.closed().catch(() => undefined)));
  });
  afterAll(async () => {
    await dropDatabase(database);
    await rm(root, { recursive: true, force: true });
  }, 30000);
  const settings = (overrides: Partial<PostgresConnectionSettings> = {}, name = database) =>
    ({ ...postgresSettings(name, `installation-${name}`), ...overrides }) as PostgresConnectionSettings;
  const open = (overrides: Partial<PostgresConnectionSettings> = {}, name = database) => {
    const connection = openPostgresMetadata({ helperUrl: helperUrl.href, settings: settings(overrides, name) }, () => undefined);
    opened.push(connection);
    return connection;
  };
  const failure = (work: () => unknown): unknown => {
    try { work(); } catch (error) { return error; }
    throw new Error('expected a failure');
  };
  const backend = (connection: PostgresConnection) => Number(connection.prepare('SELECT pg_backend_pid() AS pid').get()?.pid);
  async function terminate(pid: number): Promise<void> {
    const admin = await adminClient();
    try { await admin.query('SELECT pg_terminate_backend($1)', [pid]); } finally { await admin.end(); }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  it('opens at the baseline schema with its name, timeout and lock', async () => {
    const connection = open();
    expect(connection.prepare('SELECT current_setting(?) AS name').get('application_name')).toEqual({ name: 'beetle-conformance' });
    expect(connection.prepare('SELECT current_setting(?) AS value').get('statement_timeout')).toEqual({ value: '4s' });
    expect(failure(() => open())).toMatchObject({ code: 'owned' });
    await connection.closed();
    const again = open();
    expect(again.prepare('SELECT 1 AS one').get()).toEqual({ one: 1 });
    await again.closed();
  });

  it('refuses a newer schema with schema_newer and a missing one with unavailable', async () => {
    const newer = await createDatabase('UPDATE beetle_meta SET schema_version=schema_version+1;');
    const empty = `${newer}_empty`;
    const admin = await adminClient();
    await admin.query(`CREATE DATABASE ${empty}`);
    await admin.end();
    try {
      expect(failure(() => open({}, newer))).toMatchObject({ code: 'schema_newer' });
      expect(failure(() => open({}, empty))).toMatchObject({ code: 'unavailable' });
    } finally {
      await dropDatabase(newer);
      await dropDatabase(empty);
    }
  }, 30000);

  it('ends a statement at statement_timeout as unavailable and keeps the session', async () => {
    const connection = open({ statementTimeoutMs: 300 });
    expect(failure(() => connection.prepare('SELECT pg_sleep(2)').get())).toMatchObject({ code: 'unavailable' });
    expect(connection.prepare('SELECT 2 AS two').get()).toEqual({ two: 2 });
    await connection.closed();
  });

  it('stops the helper at its 32 MiB heap on an oversized result', async () => {
    const connection = open();
    const big = failure(() => connection.prepare('SELECT g, md5(g::text) AS h FROM generate_series(1, 2000000) g').all());
    expect(big).toMatchObject({ code: 'unavailable' });
    expect(failure(() => connection.prepare('SELECT 1').get())).toMatchObject({ code: 'unavailable' });
    await connection.closed();
  });

  it('reconnects once after an idle drop and takes the lock again', async () => {
    const connection = open();
    const first = backend(connection);
    await terminate(first);
    const second = backend(connection);
    expect(second).not.toBe(first);
    expect(failure(() => open())).toMatchObject({ code: 'owned' });
    await connection.closed();
  });

  it('fails a drop inside a transaction instead of retrying the write', async () => {
    const connection = open();
    connection.exec('BEGIN IMMEDIATE');
    await terminate(backend(connection));
    expect(failure(() => connection.prepare('SELECT 1').get())).toMatchObject({ code: 'unavailable' });
    await connection.closed();
  });

  it('refuses the reconnect when another backend took the lock meanwhile', async () => {
    const connection = open();
    const pid = backend(connection);
    await terminate(pid);
    const rival = open();
    expect(failure(() => connection.prepare('SELECT 1').get())).toMatchObject({ code: 'unavailable' });
    await rival.closed();
    await connection.closed();
  });

  it('carries guard flags as transaction-local settings', async () => {
    const connection = open();
    const read = () => connection.prepare("SELECT current_setting('beetle.settlement', true) AS flag").get()?.flag;
    connection.exec('BEGIN IMMEDIATE');
    const row = () => connection.prepare("SELECT current_setting('beetle.settlement_row', true) AS row").get()?.row;
    connection.guardState.raise('settlement', 'insert', ['run-1', 'attempt-1']);
    expect(read()).toBe('insert');
    expect(row()).toBe('run-1\u001fattempt-1');
    expect(connection.prepare("SELECT concat_ws(chr(31), 'run-1', 'attempt-1') AS key").get()?.key).toBe(row());
    connection.guardState.step('settlement', 'purge');
    expect([read(), row(), connection.guardState.row('settlement')]).toEqual(['purge', 'run-1\u001fattempt-1', 'run-1\u001fattempt-1']);
    connection.guardState.step('settlement', 'purge', ['row-9']);
    expect(row()).toBe('row-9');
    connection.guardState.clear('settlement');
    expect([null, '']).toContain(read() ?? null);
    expect([null, '']).toContain(row() ?? null);
    connection.guardState.raise('settlement', 'insert');
    expect([null, '']).toContain(row() ?? null);
    connection.exec('COMMIT');
    expect([null, '']).toContain(read() ?? null);
    expect(connection.guardState.flag('settlement')).toBeNull();
    expect(() => connection.guardState.raise('settlement', 'insert')).toThrow('outside a transaction');
    await connection.closed();
  });
});
