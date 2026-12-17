import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workerBundle } from '../../../tools/fixtures/worker-bundles.js';
import { moveToPostgres, moveToSqlite, MOVE_TABLES } from '../../src/adapters/outbound/metadata-move/index.js';
import type { MoveSide } from '../../src/adapters/outbound/metadata-move/index.js';
import { openSetupConnection } from '../../src/adapters/outbound/postgres/setup/index.js';
import type { PostgresConnection } from '../../src/adapters/outbound/postgres/setup/index.js';
import { dropDatabase, POSTGRES_URL, postgresSettings, requirePostgresInCi } from '../metadata-conformance/dialects.js';
import { scope, settingsFixture, storageFixture, uuid } from './fixture.js';
import { emptyDatabase, objectCount, populate } from './metadata-move-fixture.js';
import { runOptions } from './runs-fixture.js';

const installationId = settingsFixture().chain.installation.id;
const operationId = '7d0c5a4e-2f1b-4c3d-9e8f-0a1b2c3d4e5f';

requirePostgresInCi();
describe.skipIf(!POSTGRES_URL)('metadata store move between SQLite and Postgres (plan P6)', () => {
  const storage = storageFixture();
  const created: string[] = [];
  let helperUrl = '';
  beforeAll(async () => {
    helperUrl = (await workerBundle('postgresHelper', join(storage.root(), 'helper'))).href;
  }, 20000);
  afterAll(async () => {
    for (const name of created) await dropDatabase(name);
  }, 30000);

  async function database(): Promise<string> {
    const name = await emptyDatabase();
    created.push(name);
    return name;
  }
  function connect(name: string, id = installationId): PostgresConnection {
    return openSetupConnection({ helperUrl, settings: postgresSettings(name, id) });
  }
  async function populated(): Promise<string> {
    const path = storage.path();
    const metadata = await storage.open(path, runOptions());
    await populate(metadata);
    await storage.close(metadata);
    return path;
  }
  async function withConnection<T>(name: string, work: (db: PostgresConnection) => T): Promise<T> {
    const db = connect(name);
    try {
      return work(db);
    } finally {
      await db.closed();
    }
  }
  const readOnly = (path: string) => new DatabaseSync(path, { readOnly: true });

  it('moves every table there and back with equal counts, digests and identity marks', async () => {
    const path = await populated();
    const name = await database();
    const source = readOnly(path);
    const there = await withConnection(name, (db) => moveToPostgres(source, db, { installationId, operationId }));
    source.close();
    expect(there.tables.map((table) => table.table)).toEqual(MOVE_TABLES);
    expect(there.rows).toBeGreaterThan(20);
    expect(there.tables.find((table) => table.table === 'folders')?.rows).toBe(4);
    expect(there.tables.find((table) => table.table === 'history_note_grams')?.rows).toBeGreaterThan(0);

    // Back before the backend touches it (a search backfills history progress), so both ends hold the same rows.
    const back = join(storage.root(), 'back.sqlite');
    const returned = await withConnection(name, (db) => moveToSqlite(db, back, { installationId, operationId }));
    expect(returned).toEqual(there);

    // The backend's own open checks the marker row names its installation (decision 044).
    const stranger = uuid(9998);
    const wrong = { helperUrl, installationId: stranger, settings: postgresSettings(name, stranger) };
    await expect(storage.open(storage.path(), { ...runOptions(), postgres: wrong })).rejects.toMatchObject({ code: 'conflict' });
    const metadata = await storage.open(storage.path(), { ...runOptions(), postgres: { helperUrl, installationId, settings: postgresSettings(name, installationId) } });
    expect((await metadata.runs.getRun({ scope, id: uuid(70) })).note).toBe('Warm cache baseline');
    expect((await metadata.runs.listRuns({ scope, limit: 5, name: 'credit card' })).items.map((run) => run.id)).toEqual([uuid(70)]);
    await storage.close(metadata);
    const local = await storage.open(back, runOptions());
    expect((await local.runs.listRuns({ scope, limit: 5, name: 'cache base' })).items.map((run) => run.id)).toEqual([uuid(70)]);
    await storage.close(local);
  }, 60000);

  it('rolls back the whole target when a copy does not verify', async () => {
    const path = await populated();
    const name = await database();
    const source = readOnly(path);
    const corrupt = { beforeVerify: (target: MoveSide) => target.run("UPDATE folders SET name='Tampered' WHERE name='Refunds'") };
    const failure = await withConnection(name, (db) => moveToPostgres(source, db, { installationId, operationId }, corrupt)).catch((e: unknown) => e);
    source.close();
    expect(failure).toMatchObject({ name: 'MetadataMoveError', reason: 'mismatch' });
    expect(await objectCount(name)).toBe(0);

    const full = await database();
    const again = readOnly(path);
    await withConnection(full, (db) => moveToPostgres(again, db, { installationId, operationId }));
    again.close();
    const back = join(storage.root(), 'tampered.sqlite');
    const refused = await withConnection(full, (db) => moveToSqlite(db, back, { installationId, operationId }, corrupt)).catch((e: unknown) => e);
    expect(refused).toMatchObject({ reason: 'mismatch' });
    const left = new DatabaseSync(back, { readOnly: true });
    expect(left.prepare('SELECT count(*) AS n FROM folders').get()?.n).toBe(0);
    left.close();
    await rm(back, { force: true });
  }, 60000);

  it('re-verifies its own committed copy and refuses any other database', async () => {
    const path = await populated();
    const name = await database();
    const source = readOnly(path);
    try {
      const first = await withConnection(name, (db) => moveToPostgres(source, db, { installationId, operationId }));
      expect(await withConnection(name, (db) => moveToPostgres(source, db, { installationId, operationId }))).toEqual(first);
      const other = { installationId, operationId: '0f1e2d3c-4b5a-4968-8776-655443322110' };
      await expect(withConnection(name, (db) => moveToPostgres(source, db, other))).rejects.toMatchObject({ reason: 'not_empty' });
      const stranger = uuid(9999);
      const foreign = connect(name, stranger);
      try {
        expect(() => moveToPostgres(source, foreign, { installationId: stranger, operationId })).toThrow(expect.objectContaining({ reason: 'other_installation' }));
        expect(() => moveToSqlite(foreign, join(storage.root(), 'foreign.sqlite'), { installationId: stranger, operationId })).toThrow(expect.objectContaining({ reason: 'other_installation' }));
      } finally {
        await foreign.closed();
      }
    } finally {
      source.close();
    }
  }, 60000);
});
