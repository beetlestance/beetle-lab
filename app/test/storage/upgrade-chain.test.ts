import { afterEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initialize as prior023 } from '../backend-settlement/prior023.js';
import { migration024 } from '../../src/adapters/outbound/sqlite/migration024.js';
import { migrate025 } from '../../src/adapters/outbound/sqlite/migration025.js';
import { migration026 } from '../../src/adapters/outbound/sqlite/migration026.js';
import { migration027 } from '../../src/adapters/outbound/sqlite/migration027.js';
import { migration028 } from '../../src/adapters/outbound/sqlite/migration028.js';
import { migration029 } from '../../src/adapters/outbound/sqlite/migration029.js';
import { migration030 } from '../../src/adapters/outbound/sqlite/migration030.js';
import { migration031 } from '../../src/adapters/outbound/sqlite/migration031.js';
import { migration032 } from '../../src/adapters/outbound/sqlite/migration032.js';
import { migration033 } from '../../src/adapters/outbound/sqlite/migration033.js';
import { migration034 } from '../../src/adapters/outbound/sqlite/migration034.js';
import { migration035 } from '../../src/adapters/outbound/sqlite/migration035.js';
import { migration036 } from '../../src/adapters/outbound/sqlite/migration036.js';
import { migration037 } from '../../src/adapters/outbound/sqlite/migration037.js';
import { migration038 } from '../../src/adapters/outbound/sqlite/migration038.js';
import { migration039 } from '../../src/adapters/outbound/sqlite/migration039.js';
import { migration040 } from '../../src/adapters/outbound/sqlite/migration040.js';
import { migration041 } from '../../src/adapters/outbound/sqlite/migration041.js';
import { migration042 } from '../../src/adapters/outbound/sqlite/migration042.js';
import { migration043 } from '../../src/adapters/outbound/sqlite/migration043.js';
import { migration044 } from '../../src/adapters/outbound/sqlite/migration044.js';
import { migration045 } from '../../src/adapters/outbound/sqlite/migration045.js';
import { migration046 } from '../../src/adapters/outbound/sqlite/migration046.js';
import { migration047 } from '../../src/adapters/outbound/sqlite/migration047.js';
import { migrate048 } from '../../src/adapters/outbound/sqlite/migration048.js';
import { migration049 } from '../../src/adapters/outbound/sqlite/migration049.js';
import { migration050 } from '../../src/adapters/outbound/sqlite/migration050.js';
import { migration051 } from '../../src/adapters/outbound/sqlite/migration051.js';
import { migration052 } from '../../src/adapters/outbound/sqlite/migration052.js';
import { migration053 } from '../../src/adapters/outbound/sqlite/migration053.js';
import { migration054 } from '../../src/adapters/outbound/sqlite/migration054.js';
import { migration055 } from '../../src/adapters/outbound/sqlite/migration055.js';
import { registerBackendSettlement } from '../../src/adapters/outbound/sqlite/backend-settlement-guard/index.js';
import { registerRetentionAccounting } from '../../src/adapters/outbound/sqlite/retention-accounting-guard/index.js';
import { transaction } from '../../src/adapters/outbound/sqlite/transaction.js';
import { initialize, METADATA_SCHEMA_VERSION } from '../../src/adapters/outbound/sqlite/schema.js';
import {
  inspectColdMetadataForUpgrade,
  METADATA_UPGRADE_SOURCE_VERSION,
} from '../../src/adapters/outbound/sqlite/cold-inspection/index.js';
import { seedFoundation, enqueue } from './execution-foundation-fixtures.js';

/**
 * Decision 043: one `setup upgrade` runs the whole forward chain from wherever the store
 * stands. Every recorded schema the upgrade accepts, from the oldest supported source to the
 * one before current, is built from the shipped migration text with the same populated data,
 * then migrated to current in one go.
 */
const later: readonly (string | ((db: DatabaseSync) => void))[] = [
  migration030,
  migration031,
  migration032,
  migration033,
  migration034,
  migration035,
  migration036,
  migration037,
  migration038,
  migration039,
  migration040,
  migration041,
  migration042,
  migration043,
  migration044,
  migration045,
  migration046,
  migration047,
  migrate048,
  migration049,
  migration050,
  migration051,
  migration052,
  migration053,
  migration054,
  migration055,
];
const roots: string[] = [];
// A signed-in automatic-profile browser before schema 48 kept its cookie in plain text.
const cookie = 'PLAINTEXT_COOKIE_CANARY'.padEnd(43, 'c');
const legacySession = JSON.stringify({
  cookie,
  csrfToken: 'b'.repeat(43),
  expiresAt: '2026-11-12T08:00:00.000Z',
  issuedAt: '2026-11-12T00:00:00.000Z',
});
// From schema 48 a stored session is already hashed in place, so a store at 48 or later holds this form.
const hashedSession = legacySession.replace(
  `"cookie":"${cookie}"`,
  `"cookieSha256":"${createHash('sha256').update(cookie).digest('base64url')}"`,
);
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
/** A populated store at `version`: schema 29 with data, then the shipped steps up to `version`. */
async function populatedAt(version: number): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `beetle-chain-${version}-`));
  roots.push(root);
  const path = join(root, 'metadata.sqlite');
  const db = prior023(path);
  try {
    registerBackendSettlement(db);
    registerRetentionAccounting(db);
    transaction(db, () => db.exec(migration024));
    transaction(db, () => migrate025(db));
    for (const sql of [migration026, migration027, migration028, migration029]) transaction(db, () => db.exec(sql));
    const store = seedFoundation(db, 4_000_000);
    for (const id of [70, 71, 72, 73]) enqueue(db, store, id);
    for (const step of later.slice(0, version - 29))
      transaction(db, () => (typeof step === 'string' ? db.exec(step) : step(db)));
    db.prepare('INSERT INTO local_browser_session(id,version,session_json) VALUES(1,?,?)').run(
      ...(version < 48 ? [1, legacySession] : [2, hashedSession]),
    );
  } finally {
    db.close();
  }
  return path;
}
function read<T>(path: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON');
    return work(db);
  } finally {
    db.close();
  }
}
const data = (db: DatabaseSync) => ({
  organizations: db.prepare('SELECT id,name,slug FROM organizations ORDER BY id').all(),
  workspaces: db.prepare('SELECT id,organization_id,name FROM workspaces ORDER BY id').all(),
  suites: db.prepare('SELECT id,workspace_id,name FROM suites ORDER BY id').all(),
  revisions: db.prepare('SELECT id,suite_id FROM suite_revisions ORDER BY id').all(),
  runs: db.prepare('SELECT id,suite_id,revision_id,state,requested_at FROM runs ORDER BY id').all(),
  attempts: db.prepare('SELECT id,run_id,offer_json FROM attempts ORDER BY id').all(),
  settings: db.prepare('SELECT kind,version,value_json FROM settings ORDER BY kind,scope_key').all(),
});
const versions = Array.from(
  { length: METADATA_SCHEMA_VERSION - METADATA_UPGRADE_SOURCE_VERSION },
  (_, index) => METADATA_UPGRADE_SOURCE_VERSION + index,
);

it('covers every recorded schema from the oldest upgrade source to the one before current', () => {
  expect(versions[0]).toBe(29);
  expect(later).toHaveLength(METADATA_SCHEMA_VERSION - 29);
});

it.each(versions)(
  'migrates a populated store at schema %i to current in one go with its data intact',
  async (version) => {
    const path = await populatedAt(version);
    const before = read(path, (db) => {
      expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(version);
      const id = String(db.prepare("SELECT id FROM settings WHERE scope_key='installation'").get()!.id);
      expect(inspectColdMetadataForUpgrade(db, id)).toMatchObject({ schema: version, installationId: id });
      return data(db);
    });
    expect(before.runs).toHaveLength(4);
    initialize(path).close();
    read(path, (db) => {
      expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(METADATA_SCHEMA_VERSION);
      expect(data(db)).toEqual(before);
      expect(db.prepare('SELECT version,session_json FROM local_browser_session').all()).toEqual([
        { version: 2, session_json: hashedSession },
      ]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    });
  },
);
