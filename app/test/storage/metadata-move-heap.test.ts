import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workerBundle } from '../../../tools/fixtures/worker-bundles.js';
import { moveToPostgres, moveToSqlite } from '../../src/adapters/outbound/metadata-move/index.js';
import { openSetupConnection } from '../../src/adapters/outbound/postgres/setup/index.js';
import type { PostgresConnection } from '../../src/adapters/outbound/postgres/setup/index.js';
import { adminClient, dropDatabase, POSTGRES_URL, postgresSettings, requirePostgresInCi } from '../metadata-conformance/dialects.js';
import { settingsFixture, storageFixture } from './fixture.js';
import { emptyDatabase, populate } from './metadata-move-fixture.js';
import { runOptions } from './runs-fixture.js';

const installationId = settingsFixture().chain.installation.id;
const firstOperation = '5b2e8f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
const operationId = '6c3f9a2b-4d5e-4f6a-9b0c-1d2e3f4a5b6c';
/** Rows near the 2 MiB receipt cap: together far more than the helper's 32 MiB heap. */
const WIDE_ROWS = 48;
const WIDE_BYTES = 2_000_000;

// Plan P7: the helper's 32 MiB heap holds under the largest metadata rows on the move's real
// read and write paths, both ways (a page is bounded by bytes, not only by rows).
requirePostgresInCi();
describe.skipIf(!POSTGRES_URL)('metadata move under the helper heap cap (plan P7)', () => {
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
  async function within<T>(db: PostgresConnection, work: (db: PostgresConnection) => T): Promise<T> {
    try {
      return work(db);
    } finally {
      await db.closed();
    }
  }

  it('moves 48 receipts of 2 MB each back to SQLite and on to a second database without breaking the bridge', async () => {
    const path = storage.path();
    const metadata = await storage.open(path, runOptions());
    await populate(metadata, { run: false });
    await storage.close(metadata);
    const first = await database();
    const connect = (name: string): PostgresConnection => openSetupConnection({ helperUrl, settings: postgresSettings(name, installationId) });
    const source = new DatabaseSync(path, { readOnly: true });
    await within(connect(first), (db) => moveToPostgres(source, db, { installationId, operationId: firstOperation }));
    source.close();
    // Written by the server, not through the helper: only the move's own reads and writes carry them.
    const admin = await adminClient(first);
    try {
      await admin.query(
        `INSERT INTO receipts(scope_key,request_id,digest,result_json)
          SELECT 'installation', 'wide-' || lpad(n::text, 4, '0'), repeat('d', 64),
            '{"padding":"' || repeat(chr(97 + n % 26), $1::int) || '"}'
          FROM generate_series(1, $2::int) AS n`,
        [WIDE_BYTES - 16, WIDE_ROWS],
      );
    } finally {
      await admin.end();
    }

    const back = join(storage.root(), 'wide-back.sqlite');
    const returned = await within(connect(first), (db) => moveToSqlite(db, back, { installationId, operationId }));
    expect(returned.tables.find((table) => table.table === 'receipts')?.rows).toBeGreaterThanOrEqual(WIDE_ROWS);
    const wide = new DatabaseSync(back, { readOnly: true });
    const second = await database();
    const onward = await within(connect(second), (db) => moveToPostgres(wide, db, { installationId, operationId }));
    wide.close();
    expect(onward).toEqual(returned);
  }, 180000);
});
