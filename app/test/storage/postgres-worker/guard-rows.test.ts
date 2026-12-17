import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setGuardFrameSql } from '../../../src/adapters/outbound/postgres/dialect.js';
import { guardRowKey } from '../../../src/adapters/outbound/sqlite/guard-state/index.js';
import {
  POSTGRES_URL,
  adminClient,
  createDatabase,
  dropDatabase,
  requirePostgresInCi,
} from '../../metadata-conformance/dialects.js';

/**
 * The frame row key on a live server (plan P5): the settings `PostgresConnection` writes
 * (`setGuardFrameSql`, `guardRowKey`) admit a guarded write only for the frame's own row. The
 * parity snapshots (`*_other_row` cases) record the same refusal for every row-keyed trigger.
 */
const run = '00000000-0000-4000-8000-000000000a01';
const attempt = '00000000-0000-4000-8000-000000000a02';
const deletion = '00000000-0000-4000-8000-000000000a03';
const other = '00000000-0000-4000-8000-000000000fff';
const org = '00000000-0000-4000-8000-000000000a04';
const ws = '00000000-0000-4000-8000-000000000a05';
const retired = `INSERT INTO backend_retired_runs(run_id,attempt_id,deletion_id,organization_id,workspace_id,tombstone_json,tombstone_digest,charged_bytes)
 VALUES('${run}','${attempt}','${deletion}','${org}','${ws}','{"organizationId":"${org}","workspaceId":"${ws}"}','${'a'.repeat(64)}',2560)`;

requirePostgresInCi();
describe.skipIf(!POSTGRES_URL)('Postgres guard row keys', () => {
  let database: string;
  let client: Client;
  beforeAll(async () => {
    database = await createDatabase();
    client = await adminClient(database);
  }, 30000);
  afterAll(async () => {
    await client?.end();
    if (database) await dropDatabase(database);
  }, 30000);

  /** Runs `sql` in a rolled-back transaction with the settlement frame at `flag` for `row`. */
  async function inFrame(flag: string, row: readonly string[] | null, sql: string): Promise<string> {
    await client.query('BEGIN');
    try {
      await client.query(setGuardFrameSql('settlement'), [flag, row ? guardRowKey(row) : '']);
      await client.query(sql);
      return 'permit';
    } catch (error) {
      const { code, message } = error as { code?: string; message: string };
      return `${code}: ${message}`;
    } finally {
      await client.query('ROLLBACK');
    }
  }

  const REFUSED = '23000: settlement requires validated transaction';

  it('admits the insert of the frame’s own row past the trigger', async () => {
    // No workspace row exists, so the admitted insert stops at the foreign key, checked after BEFORE triggers.
    expect(await inFrame('insert', [run, attempt, deletion], retired)).toMatch(
      /^23503: .*backend_retired_runs_workspace_id_organization_id_fkey/,
    );
  });

  it('refuses another row inside the same frame and phase', async () => {
    expect(await inFrame('insert', [run, attempt, other], retired)).toBe(REFUSED);
    expect(await inFrame('insert', [other, attempt, deletion], retired)).toBe(REFUSED);
    expect(await inFrame('insert', [run, attempt], retired)).toBe(REFUSED);
  });

  it('refuses a frame that names no row', async () => {
    expect(await inFrame('insert', null, retired)).toBe(REFUSED);
  });
});
