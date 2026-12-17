import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workerBundle } from '../../../tools/fixtures/worker-bundles.js';
import {
  canCreateSchema,
  copyMetadataSchema,
  hasSchemaCopy,
  moveToPostgres,
  MOVE_TABLES,
} from '../../src/adapters/outbound/metadata-move/index.js';
import type { MoveSide } from '../../src/adapters/outbound/metadata-move/index.js';
import { openSetupConnection } from '../../src/adapters/outbound/postgres/setup/index.js';
import type { PostgresConnection } from '../../src/adapters/outbound/postgres/setup/index.js';
import { upgradeSchemaName } from '../../src/bootstrap/metadata-binding.js';
import {
  adminClient,
  dropDatabase,
  POSTGRES_URL,
  postgresSettings,
  requirePostgresInCi,
} from '../metadata-conformance/dialects.js';
import { scope, settingsFixture, storageFixture, uuid } from './fixture.js';
import { emptyDatabase, populate } from './metadata-move-fixture.js';
import { runOptions } from './runs-fixture.js';

// Plan P7: the upgrade's server-side copy of the metadata schema, against a real PostgreSQL 19.
const installationId = settingsFixture().chain.installation.id;
const moveId = '7d0c5a4e-2f1b-4c3d-9e8f-0a1b2c3d4e5f';
const first = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c01';
const second = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c02';

requirePostgresInCi();
describe.skipIf(!POSTGRES_URL)('metadata schema copy for an upgrade (plan P7)', () => {
  const storage = storageFixture();
  const created: string[] = [];
  let helperUrl = '';
  beforeAll(async () => {
    helperUrl = (await workerBundle('postgresHelper', join(storage.root(), 'helper'))).href;
  }, 20000);
  afterAll(async () => {
    for (const name of created) await dropDatabase(name);
  }, 30000);

  function connect(name: string, schema?: string, id = installationId): PostgresConnection {
    return openSetupConnection({ helperUrl, settings: postgresSettings(name, id) }, undefined, schema);
  }
  async function withConnection<T>(name: string, schema: string | undefined, work: (db: PostgresConnection) => T) {
    const db = connect(name, schema);
    try {
      return work(db);
    } finally {
      await db.closed();
    }
  }
  /** A database holding a populated installation in its default schema, as a move creates it. */
  async function installed(): Promise<string> {
    const path = storage.path();
    const metadata = await storage.open(path, runOptions());
    await populate(metadata);
    await storage.close(metadata);
    const name = await emptyDatabase('beetle_p7');
    created.push(name);
    const source = new DatabaseSync(path, { readOnly: true });
    try {
      await withConnection(name, undefined, (db) =>
        moveToPostgres(source, db, { installationId, operationId: moveId }),
      );
    } finally {
      source.close();
    }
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
  const postgres = (name: string, schema?: string) => ({
    helperUrl,
    installationId,
    settings: { ...postgresSettings(name, installationId), ...(schema ? { schema } : {}) },
  });

  it('copies every table into beetle_<operation>, verified, and the backend serves the copy', async () => {
    const name = await installed();
    const target = upgradeSchemaName(first);
    const copy = await withConnection(name, undefined, (db) => {
      expect(canCreateSchema(db)).toBe(true);
      return copyMetadataSchema(db, { installationId, operationId: first, target });
    });
    expect(copy).toMatchObject({ source: 'public', target, dropped: [] });
    expect(copy.tables.map((table) => table.table)).toEqual(MOVE_TABLES);
    expect(copy.tables.find((table) => table.table === 'folders')?.rows).toBe(4);
    expect(await schemas(name)).toEqual([target]);
    // A rerun of the same operation verifies the committed copy again (before anything serves it).
    const again = await withConnection(name, undefined, (db) =>
      copyMetadataSchema(db, { installationId, operationId: first, target }),
    );
    expect(again.tables).toEqual(copy.tables);
    expect(
      await withConnection(name, undefined, (db) => hasSchemaCopy(db, target, { installationId, operationId: first })),
    ).toBe(true);

    // The worker on the copy: its marker, its rows; a write lands in the copy, not the source.
    const metadata = await storage.open(storage.path(), { ...runOptions(), postgres: postgres(name, target) });
    expect((await metadata.runs.getRun({ scope, id: uuid(70) })).note).toBe('Warm cache baseline');
    expect((await metadata.runs.listRuns({ scope, limit: 5, name: 'credit card' })).items.map((run) => run.id)).toEqual(
      [uuid(70)],
    );
    await storage.close(metadata);
  }, 90000);

  it('rolls back the whole copy when it does not verify, and keeps one previous schema', async () => {
    const name = await installed();
    const target = upgradeSchemaName(first);
    const corrupt = {
      beforeVerify: (side: MoveSide) => side.run("UPDATE folders SET name='Tampered' WHERE name='Refunds'"),
    };
    const failure = await withConnection(name, undefined, (db) =>
      copyMetadataSchema(db, { installationId, operationId: first, target }, corrupt),
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: 'MetadataMoveError', reason: 'mismatch' });
    expect(await schemas(name)).toEqual([]);

    await withConnection(name, undefined, (db) =>
      copyMetadataSchema(db, { installationId, operationId: first, target }),
    );
    // The next upgrade copies from the bound copy; the default schema is the operator's and stays.
    const next = upgradeSchemaName(second);
    const copy = await withConnection(name, target, (db) =>
      copyMetadataSchema(db, { installationId, operationId: second, target: next }),
    );
    expect(copy).toMatchObject({ source: target, target: next, dropped: [] });
    expect(await schemas(name)).toEqual([target, next].sort());
    // A third, from the newest: the oldest upgrade schema is dropped, the bound one kept.
    const third = upgradeSchemaName(uuid(77));
    const latest = await withConnection(name, next, (db) =>
      copyMetadataSchema(db, { installationId, operationId: uuid(77), target: third }),
    );
    expect(latest.dropped).toEqual([target]);
    expect(await schemas(name)).toEqual([next, third].sort());
  }, 90000);

  it('refuses another installation and a target that is not its own', async () => {
    const name = await installed();
    const target = upgradeSchemaName(first);
    await withConnection(name, undefined, (db) =>
      copyMetadataSchema(db, { installationId, operationId: first, target }),
    );
    await expect(
      withConnection(name, undefined, (db) => copyMetadataSchema(db, { installationId, operationId: second, target })),
    ).rejects.toMatchObject({ reason: 'not_empty' });
    const stranger = uuid(9999);
    const foreign = connect(name, undefined, stranger);
    try {
      expect(() =>
        copyMetadataSchema(foreign, {
          installationId: stranger,
          operationId: second,
          target: upgradeSchemaName(second),
        }),
      ).toThrow(expect.objectContaining({ reason: 'other_installation' }));
    } finally {
      await foreign.closed();
    }
  }, 90000);
});
