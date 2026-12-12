import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initializePrior021 } from '../storage-settlement/prior021.js';
import { registerSettlementGuard } from '../../src/journal/settlement-guard/index.js';
import { registerRejectedFunding } from '../../src/journal/rejected-controls/guard.js';
import { registerNoTaskReceipt } from '../../src/journal/no-task-receipts/store.js';
import { migration022 } from '../../src/journal/migration022.js';
import { migration023 } from '../../src/journal/migration023.js';
import { migration024 } from '../../src/journal/migration024.js';
import { migration025 } from '../../src/journal/migration025.js';
import { migration026 } from '../../src/journal/migration026.js';
import { migration027 } from '../../src/journal/migration027.js';
import { migration028 } from '../../src/journal/migration028.js';
import { migration029 } from '../../src/journal/migration029.js';
import { migration030 } from '../../src/journal/migration030.js';
import { migration031 } from '../../src/journal/migration031.js';
import { transaction } from '../../src/journal/sql.js';
import { initialize, JOURNAL_SCHEMA_VERSION } from '../../src/journal/schema.js';
import { readJournalAuthority } from '../../src/journal/authority.js';
import {
  inspectColdJournalForUpgrade,
  JOURNAL_UPGRADE_SOURCE_VERSION,
} from '../../src/journal/cold-inspection/index.js';

/**
 * Decision 043: one `setup upgrade` runs the Journal's whole forward chain from wherever it
 * stands. Every recorded schema the upgrade accepts, from the oldest supported source to the
 * one before current, is built from the shipped migration text and migrated to current in
 * one go, keeping its authority and settings.
 */
const later: readonly string[] = [migration026, migration027, migration028, migration029, migration030, migration031];
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function journalAt(version: number): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `beetle-journal-chain-${version}-`));
  roots.push(root);
  const path = join(root, 'journal.sqlite');
  const db = initializePrior021(path);
  try {
    registerSettlementGuard(db);
    registerRejectedFunding(db);
    registerNoTaskReceipt(db);
    transaction(db, () => {
      for (const sql of [migration022, migration023, migration024, migration025]) db.exec(sql);
    });
    for (const sql of later.slice(0, version - 25)) transaction(db, () => db.exec(sql));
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
const kept = (db: DatabaseSync) => ({
  authority: readJournalAuthority(db),
  settings: db.prepare('SELECT id,configuration_json FROM admission_settings ORDER BY id').all(),
});
const versions = Array.from(
  { length: JOURNAL_SCHEMA_VERSION - JOURNAL_UPGRADE_SOURCE_VERSION },
  (_, index) => JOURNAL_UPGRADE_SOURCE_VERSION + index,
);

it('covers every recorded schema from the oldest upgrade source to the one before current', () => {
  expect(versions[0]).toBe(26);
  expect(25 + later.length).toBe(JOURNAL_SCHEMA_VERSION);
});

it.each(versions)('migrates a Journal at schema %i to current in one go, keeping its authority', async (version) => {
  const path = await journalAt(version);
  const before = read(path, (db) => {
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(version);
    const value = kept(db);
    expect(inspectColdJournalForUpgrade(db, value.authority)).toMatchObject({ schema: version, blockers: [] });
    return value;
  });
  initialize(path).close();
  read(path, (db) => {
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(JOURNAL_SCHEMA_VERSION);
    expect(kept(db)).toEqual(before);
    expect(inspectColdJournalForUpgrade(db, before.authority).schema).toBe(JOURNAL_SCHEMA_VERSION);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  });
});
