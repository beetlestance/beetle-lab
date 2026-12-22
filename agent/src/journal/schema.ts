import { migration026 } from './migration026.js';
import { registerStoppedHistory } from './stopped-history-store.js';
import { migration030 } from './migration030.js';
import { migration031 } from './migration031.js';
import { migration032 } from './migration032.js';
import { migration029 } from './migration029.js';
import { migration028 } from './migration028.js';
import { migration027 } from './migration027.js';
import { migration025 } from './migration025.js';
import { migration024 } from './migration024.js';
import { registerNoTaskReceipt } from './no-task-receipts/store.js';
import { migration023 } from './migration023.js';
import { registerRejectedFunding } from './rejected-controls/guard.js';
import { migration022 } from './migration022.js';
import { registerSettlementGuard } from './settlement-guard/index.js';
import { migration021 } from './migration021.js';
import { registerRuntimeAssociationValidation } from './runtime-associations/index.js';
import { migration020 } from './migration020.js';
import { registerCleanupReceiptValidation } from './cleanup-receipts/validation.js';
import { migration019 } from './migration019.js';
import { registerCleanupProgressValidation } from './cleanup-progress/validation.js';
import { migration018 } from './migration018.js';
import { registerCleanupPlanValidation } from './cleanup-plans/index.js';
import { migration017 } from './migration017.js';
import { registerRetirementValidation } from './retirement/index.js';
import { migration016 } from './migration016.js';
import { registerNamespaceValidation } from './staging-namespace/index.js';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Failure, transaction } from './sql.js';
import { migration003 } from './migration003.js';
import { migration004 } from './supervision.js';
import { migration006 } from './migration006.js';
import { migration005 } from './migration005.js';
import { migration007 } from './migration007.js';
import { migration008 } from './migration008.js';
import { migration009 } from './migration009.js';
import { migration010 } from './migration010.js';
import { migration011 } from './migration011.js';
import { migration012 } from './migration012.js';
import { migration013 } from './migration013.js';
import { migration014 } from './migration014.js';
import { migration015 } from './migration015.js';

export const JOURNAL_SCHEMA_VERSION = 32;

// Rebuild only the foundation's fixed sequence constraint. Copy immutable JSON and
// row IDs verbatim, including original UUID spellings and durable cancel intent.
export const migration002 = `
  ALTER TABLE accepted_attempts RENAME TO accepted_attempts_v1;
  CREATE TABLE accepted_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attempt_id TEXT NOT NULL UNIQUE, organization_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
    intent_digest TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation = 1),
    state TEXT NOT NULL CHECK(state = 'offered'),
    last_seq INTEGER NOT NULL CHECK(last_seq BETWEEN 0 AND 9007199254740990),
    cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0,1)),
    offer_json TEXT NOT NULL CHECK(length(CAST(offer_json AS BLOB)) <= 1048576),
    canonical_json TEXT NOT NULL CHECK(length(CAST(canonical_json AS BLOB)) <= 1048576),
    retained_start_seq INTEGER NOT NULL DEFAULT 0 CHECK(retained_start_seq >= 0),
    acknowledged_seq INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged_seq BETWEEN 0 AND last_seq),
    spool_bytes INTEGER NOT NULL DEFAULT 0 CHECK(spool_bytes BETWEEN 0 AND quota_bytes),
    spool_rows INTEGER NOT NULL DEFAULT 0 CHECK(spool_rows BETWEEN 0 AND 65536),
    quota_bytes INTEGER NOT NULL DEFAULT 67108864 CHECK(quota_bytes BETWEEN 1024 AND 67108864),
    wrapper_high INTEGER NOT NULL DEFAULT 0, supervisor_high INTEGER NOT NULL DEFAULT 0,
    wrapper_expired INTEGER NOT NULL DEFAULT 0, supervisor_expired INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO accepted_attempts (id, attempt_id, organization_id, workspace_id, intent_digest,
    generation, state, last_seq, cancel_requested, offer_json, canonical_json)
    SELECT id, attempt_id, organization_id, workspace_id, intent_digest, generation, state,
      last_seq, cancel_requested, offer_json, canonical_json FROM accepted_attempts_v1;
  DROP TABLE accepted_attempts_v1;
  CREATE TABLE event_spool (
    attempt_id TEXT NOT NULL REFERENCES accepted_attempts(attempt_id),
    generation INTEGER NOT NULL CHECK(generation=1), seq INTEGER NOT NULL CHECK(seq>0),
    source TEXT NOT NULL CHECK(source IN ('wrapper','agent')),
    source_key INTEGER NOT NULL CHECK(source_key BETWEEN 1 AND 9007199254740991),
    canonical_json TEXT NOT NULL CHECK(length(CAST(canonical_json AS BLOB))<=65536),
    event_json TEXT NOT NULL CHECK(length(CAST(event_json AS BLOB))<=65536),
    encoded_bytes INTEGER NOT NULL CHECK(encoded_bytes BETWEEN 1 AND 65536),
    charged_bytes INTEGER NOT NULL CHECK(charged_bytes=encoded_bytes+length(CAST(canonical_json AS BLOB))+256),
    PRIMARY KEY(attempt_id,generation,seq), UNIQUE(attempt_id,generation,source,source_key)
  );
  PRAGMA user_version=2;
`;
const migration001 = `CREATE TABLE accepted_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, attempt_id TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL, workspace_id TEXT NOT NULL, intent_digest TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK(generation=1), state TEXT NOT NULL CHECK(state='offered'),
  last_seq INTEGER NOT NULL CHECK(last_seq=0),
  cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0,1)),
  offer_json TEXT NOT NULL CHECK(length(CAST(offer_json AS BLOB))<=1048576),
  canonical_json TEXT NOT NULL CHECK(length(CAST(canonical_json AS BLOB))<=1048576)
); PRAGMA user_version=1;`;

/** One committed migration step; `to` is the version it leaves the Journal at. */
interface Step {
  readonly to: number;
  run(db: DatabaseSync): void;
}
const sql =
  (statements: string) =>
  (db: DatabaseSync): void => {
    db.exec(statements);
  };
// A fresh Journal is created at version 9 in one step: its durable authority is written
// with the schema, so no reopen point exists where a new Journal looks like a legacy one.
function freshFoundation(authority: string): Step {
  return {
    to: 9,
    run: (db) => {
      for (const step of steps.slice(0, 8)) step.run(db);
      db.exec(migration009);
      db.prepare('INSERT INTO journal_authority(id,authority) VALUES (1,?)').run(authority);
    },
  };
}
const steps: readonly Step[] = [
  { to: 1, run: sql(migration001) },
  { to: 2, run: sql(migration002) },
  { to: 3, run: sql(migration003) },
  { to: 4, run: sql(migration004) },
  { to: 5, run: sql(migration005) },
  { to: 6, run: sql(migration006) },
  { to: 7, run: sql(migration007) },
  { to: 8, run: sql(migration008) },
  {
    to: 9,
    // A Journal created before version 9 has no recorded authority and requires recovery.
    run: (db) => {
      db.exec(migration009);
      db.prepare('INSERT INTO journal_authority(id,authority) VALUES (1,NULL)').run();
    },
  },
  { to: 10, run: sql(migration010) },
  { to: 11, run: migration011 },
  { to: 12, run: migration012 },
  { to: 13, run: migration013 },
  { to: 14, run: migration014 },
  { to: 15, run: migration015 },
  ...[
    migration016,
    migration017,
    migration018,
    migration019,
    migration020,
    migration021,
    migration022,
    migration023,
    migration024,
    migration025,
    migration026,
    migration027,
    migration028,
    migration029,
    migration030,
    migration031,
    migration032,
  ].map((statements, index) => ({ to: 16 + index, run: sql(statements) })),
];

function userVersion(db: DatabaseSync): unknown {
  return db.prepare('PRAGMA user_version').get()?.user_version;
}

/**
 * Each step commits on its own, in order, so every intermediate version is a valid reopen
 * point and a crash keeps every step already committed (decision 041). A step that does
 * not land exactly on its own version is refused and rolled back. `onProgress` runs after
 * each commit; the parent renews its no-progress startup deadline on it.
 */
function migrate(db: DatabaseSync, version: number, onProgress: () => void): void {
  const pending = version === 0 ? [freshFoundation(randomUUID()), ...steps.slice(9)] : steps.slice(version);
  for (const step of pending) {
    transaction(db, () => {
      step.run(db);
      if (userVersion(db) !== step.to || db.prepare('PRAGMA foreign_key_check').get()) throw new Failure('unavailable');
    });
    onProgress();
  }
}

export function initialize(path: string, onProgress: () => void = () => undefined): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: 100, enableForeignKeyConstraints: true });
  try {
    // Worker boot, the lock, the WAL switch and each migration step are reported apart:
    // on a fresh file the lock and the WAL switch each cost several fsyncs.
    onProgress();
    db.exec('PRAGMA busy_timeout=100; PRAGMA cache_size=-2048; PRAGMA locking_mode=EXCLUSIVE;');
    // A new, empty file switches to WAL before its first write: creating it then costs one
    // statement of about four fsyncs instead of six, plus three more for a later switch.
    if (db.prepare('PRAGMA page_count').get()?.page_count === 0) db.exec('PRAGMA journal_mode=WAL;');
    db.exec('BEGIN EXCLUSIVE; COMMIT;');
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (typeof version !== 'number' || version > JOURNAL_SCHEMA_VERSION) throw new Failure('schema_newer');
    onProgress();
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
    registerJournalFunctions(db);
    onProgress();
    migrate(db, version, onProgress);
    // Samples and process-owned guard readiness are not valid startup authority.
    // Preserve configurations, clocks, queue and charged ownership; require refresh.
    db.prepare('UPDATE admission_settings SET observation_json=NULL WHERE id=1').run();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function registerJournalFunctions(db: DatabaseSync): void {
  registerStoppedHistory(db);
  registerNoTaskReceipt(db);
  registerRejectedFunding(db);
  registerSettlementGuard(db);
  registerRuntimeAssociationValidation(db);
  registerNamespaceValidation(db);
  registerRetirementValidation(db);
  registerCleanupPlanValidation(db);
  registerCleanupProgressValidation(db);
  registerCleanupReceiptValidation(db);
}
export function prepareColdJournalCopy(db: DatabaseSync): void {
  if (db.prepare('PRAGMA user_version').get()?.user_version !== JOURNAL_SCHEMA_VERSION)
    throw new Failure('schema_newer');
  registerJournalFunctions(db);
}
