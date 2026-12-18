import { inputLifecycleGuards } from '../../src/adapters/outbound/sqlite/input-guards.js';
import { exportGuards } from '../../src/adapters/outbound/sqlite/export-jobs/guards.js';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { migration025 } from '../../src/adapters/outbound/sqlite/migration025.js';
import { migration031 } from '../../src/adapters/outbound/sqlite/migration031.js';
import { migration032 } from '../../src/adapters/outbound/sqlite/migration032.js';
import { migration033 } from '../../src/adapters/outbound/sqlite/migration033.js';
import { absentProjection, finalProjection } from '../../src/adapters/outbound/sqlite/migration029.js';
import { headerGuards } from '../../src/adapters/outbound/sqlite/output-payloads/guards.js';
import { migration051 } from '../../src/adapters/outbound/sqlite/migration051.js';
import { migration052 } from '../../src/adapters/outbound/sqlite/migration052.js';
import { migration053 } from '../../src/adapters/outbound/sqlite/migration053.js';
import { migration054 } from '../../src/adapters/outbound/sqlite/migration054.js';
import { migration034 } from '../../src/adapters/outbound/sqlite/migration034.js';
import { transaction } from '../../src/adapters/outbound/sqlite/transaction.js';
import { settlementGuards } from '../../src/adapters/outbound/sqlite/backend-settlement/guards.js';
import { migration042 } from '../../src/adapters/outbound/sqlite/migration042.js';
import { stoppedHistoryProjection } from '../../src/adapters/outbound/sqlite/migration041.js';

const version = (db: DatabaseSync) => Number(db.prepare('PRAGMA user_version').get()?.user_version);
const graph = (db: DatabaseSync) =>
  db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name').all();
const exists = (db: DatabaseSync, type: string, name: string) =>
  db.prepare('SELECT 1 FROM sqlite_schema WHERE type=? AND name=?').get(type, name) !== undefined;
/** Exact migration003 text, so the restored index matches the shipped predecessor graph. */
const pinLookup = 'CREATE INDEX input_pins_lookup ON revision_input_pins(organization_id,workspace_id,input_id)';
/** Migration 034 narrowed this settlement guard; earlier schemas carry the original text. */
const suitesGuard = /CREATE TRIGGER settlement_suites_update [\s\S]*?END;/.exec(settlementGuards)![0];

/** Removes exactly the migration034 objects. Latest-Run columns and revision Run counts are
 * derived, and migration 034 recomputes them, so nothing retained is lost. */
function dropListing(db: DatabaseSync): void {
  for (const match of migration034.matchAll(/CREATE (TRIGGER|INDEX) ([a-z_]+)/g))
    db.exec(`DROP ${match[1]} ${match[2]}`);
  db.exec(`${suitesGuard}DROP TABLE suite_revision_run_counts;ALTER TABLE suites DROP COLUMN latest_group;
  ALTER TABLE suites DROP COLUMN latest_requested_at;ALTER TABLE suites DROP COLUMN latest_run_id;`);
}

/** Removes exactly the migration033 objects (the table takes its own index and triggers); caller owns the transaction. */
function dropPins(db: DatabaseSync): void {
  db.exec('DROP TRIGGER run_pin_removal_guard;DROP TABLE run_pins;');
}
/** Removes exactly the migration031 objects; the caller owns the transaction and the version. */
function dropAuthoring(db: DatabaseSync): void {
  db.exec(`DROP TRIGGER run_notes_history_update;DROP TRIGGER run_notes_history_insert;DROP INDEX history_note_owner;
  DROP TABLE history_note_grams;DROP TRIGGER run_notes_retained;DROP TRIGGER run_notes_next;DROP TRIGGER run_notes_first;
  DROP TABLE run_notes;DROP TRIGGER revisions_metadata_insert;DROP INDEX IF EXISTS run_events_runtime;
  ALTER TABLE suite_revisions DROP COLUMN saved_by;ALTER TABLE suite_revisions DROP COLUMN message;
  ALTER TABLE suite_revisions DROP COLUMN saved_at;ALTER TABLE suites DROP COLUMN description;`);
}
/** Removes exactly the migration032 objects and restores the 003 pin index; caller owns transaction and version. */
function dropInputMetadata(db: DatabaseSync): void {
  db.exec(`DROP TRIGGER input_usage_count;DROP TRIGGER input_usage_counts_no_delete;DROP TRIGGER input_usage_counts_update;
  DROP TRIGGER input_usage_counts_insert;DROP TABLE input_usage_counts;DROP INDEX input_pins_usage;${pinLookup};
  DROP TRIGGER input_shapes_no_delete;DROP TRIGGER input_shapes_no_update;DROP TRIGGER input_shapes_insert;
  DROP TABLE input_shapes;DROP TRIGGER inputs_times_update;DROP TRIGGER inputs_times_insert;
  ALTER TABLE input_blobs DROP COLUMN published_at;ALTER TABLE input_blobs DROP COLUMN created_at;`);
}
/** Recorded input facts can never be rewound; derived usage counts are dropped with their table. */
function assertNoInputMetadata(db: DatabaseSync): void {
  assert(
    !db.prepare('SELECT 1 FROM input_blobs WHERE created_at IS NOT NULL OR published_at IS NOT NULL LIMIT 1').get(),
    'Cannot project fixture with input times',
  );
  assert(!db.prepare('SELECT 1 FROM input_shapes LIMIT 1').get(), 'Cannot project fixture with input shapes');
}
/** Removes exactly the migration051 objects; a recorded copy release can never be rewound. */
function dropCopyReleases(db: DatabaseSync, initial: number): void {
  if (initial < 51) return;
  assert(!db.prepare('SELECT 1 FROM output_copy_releases LIMIT 1').get(), 'Cannot project a copy release');
  for (const match of migration051.matchAll(/CREATE TRIGGER ([a-z_]+)/g)) db.exec(`DROP TRIGGER ${match[1]}`);
  db.exec('DROP TABLE output_copy_releases');
}
/** Removes exactly the migration052 objects; a claimed OIDC owner can never be rewound. */
function dropOidcOwner(db: DatabaseSync, initial: number): void {
  if (initial < 52) return;
  assert(!db.prepare('SELECT 1 FROM oidc_owner LIMIT 1').get(), 'Cannot project a claimed OIDC owner');
  for (const match of migration052.matchAll(/CREATE TRIGGER ([a-z_]+)/g)) db.exec(`DROP TRIGGER ${match[1]}`);
  db.exec('DROP TABLE oidc_owner');
}
/** Removes exactly the migration053 objects; a created automation token can never be rewound. */
function dropAutomationToken(db: DatabaseSync, initial: number): void {
  if (initial < 53) return;
  assert(!db.prepare('SELECT 1 FROM automation_token LIMIT 1').get(), 'Cannot project an automation token');
  for (const match of migration053.matchAll(/CREATE TRIGGER ([a-z_]+)/g)) db.exec(`DROP TRIGGER ${match[1]}`);
  db.exec('DROP TABLE automation_token');
}
/** Removes exactly the migration054 objects; a set-aside attempt can never be rewound. */
function dropSetAsides(db: DatabaseSync, initial: number): void {
  if (initial < 54) return;
  assert(!db.prepare('SELECT 1 FROM attempt_set_asides LIMIT 1').get(), 'Cannot project a set-aside attempt');
  for (const match of migration054.matchAll(/CREATE TRIGGER ([a-z_]+)/g)) db.exec(`DROP TRIGGER ${match[1]}`);
  db.exec('DROP TABLE attempt_set_asides');
}
/** Migration 048 changed no schema, only hashed a stored session cookie; a digest cannot be rewound. */
function assertNoSessionDigest(db: DatabaseSync): void {
  assert(
    !db.prepare('SELECT 1 FROM local_browser_session WHERE session_json IS NOT NULL LIMIT 1').get(),
    'Cannot project a stored session digest',
  );
}
/** Test-only projection of synthetic schema34–55 fixtures to schema33; refuse recorded newer facts. */
export function asSchema33(db: DatabaseSync): void {
  const initial = version(db);
  assert([34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55].includes(initial), 'Cannot project fixture to schema33');
  if (initial >= 48) assertNoSessionDigest(db);
  if (initial >= 39) assertNoSystemStop(db);
  if (initial >= 36) assert(!db.prepare('SELECT 1 FROM export_jobs WHERE last_agent_report_at IS NOT NULL LIMIT 1').get(),
    'Cannot project recorded agent report time');
  if (initial >= 37) assert(!db.prepare('SELECT 1 FROM run_notes WHERE updated_at IS NOT NULL LIMIT 1').get(),
    'Cannot project recorded note edit time');
  transaction(db, () => {
    dropSetAsides(db, initial);
    dropAutomationToken(db, initial);
    dropOidcOwner(db, initial);
    dropCopyReleases(db, initial);
    dropOutputHistory(db, initial);
    if (initial >= 38) restoreRetentionTrigger(db);
    if (initial >= 37) db.exec('ALTER TABLE run_notes DROP COLUMN updated_at');
    if (initial >= 36) db.exec('ALTER TABLE export_jobs DROP COLUMN last_agent_report_at');
    if (initial >= 35) db.exec('DROP INDEX exports_revision_latest');
    dropListing(db);
    db.exec('PRAGMA user_version=33');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
}
/**
 * Test-only projection of a synthetic schema31–55 fixture to schema30, peeling 036 (only without report times), 035, 034, 033, 032
 * then 031. Derived 034 listing state is dropped; run pins, authored
 * notes, descriptions, messages and input facts can never be rewound; server-stamped
 * savedAt/savedBy did not exist before 031, so they are dropped with their columns.
 * Every refusal happens before any fixture mutation.
 */
export function asSchema30(db: DatabaseSync): void {
  const initial = version(db);
  if (initial === 30) return;
  assert([31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55].includes(initial), 'Cannot project fixture to schema30');
  if (initial >= 48) assertNoSessionDigest(db);
  if (initial >= 33) assert(!db.prepare('SELECT 1 FROM run_pins LIMIT 1').get(), 'Cannot project fixture with run pins');
  assert(!db.prepare('SELECT 1 FROM run_notes LIMIT 1').get(), 'Cannot project fixture with run notes');
  assert(!db.prepare('SELECT 1 FROM suites WHERE description IS NOT NULL LIMIT 1').get(), 'Cannot project descriptions');
  assert(!db.prepare('SELECT 1 FROM suite_revisions WHERE message IS NOT NULL LIMIT 1').get(), 'Cannot project messages');
  if (initial >= 32) assertNoInputMetadata(db);
  if (initial >= 39) assertNoSystemStop(db);
  if (initial >= 36) assert(!db.prepare('SELECT 1 FROM export_jobs WHERE last_agent_report_at IS NOT NULL LIMIT 1').get(), 'Cannot project recorded agent report time');
  transaction(db, () => {
    dropSetAsides(db, initial);
    dropAutomationToken(db, initial);
    dropOidcOwner(db, initial);
    dropCopyReleases(db, initial);
    dropOutputHistory(db, initial);
    if (initial >= 38) restoreRetentionTrigger(db);
    if (initial >= 36) db.exec('ALTER TABLE export_jobs DROP COLUMN last_agent_report_at');
    if (initial >= 35) db.exec('DROP INDEX exports_revision_latest');
    if (initial >= 34) dropListing(db);
    if (initial >= 33) dropPins(db);
    if (initial >= 32) dropInputMetadata(db);
    dropAuthoring(db);
    db.exec('PRAGMA user_version=30');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
}
/**
 * Lets current Store code seed a populated predecessor schema: migration031/032/033 objects
 * exist only while `seed` runs, then the exact predecessor graph and version return.
 * Seeded revisions and inputs lose their stamped metadata exactly as a real predecessor
 * lacked it; seeded shapes and run pins are refused. 032 is added only where its pin
 * tables exist, 033 only where its retention epoch and deletion intent tables exist.
 * Migration 034 objects are never added: Store reads that would need its Run counts
 * use the revision projection modes that skip them.
 */
/** Current run intake also records the attempt target (migration 046); predecessors drop it again. */
export function withCurrentWrites<T>(db: DatabaseSync, seed: () => T): T {
  if (exists(db, 'table', 'attempt_targets')) return withCurrentAuthoring(db, seed);
  const initial = version(db);
  transaction(db, () => {
    db.exec(`CREATE TABLE attempt_targets (attempt_id TEXT PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
 target TEXT NOT NULL) WITHOUT ROWID;`);
  });
  try {
    return withCurrentAuthoring(db, seed);
  } finally {
    transaction(db, () => {
      db.exec('DROP TABLE attempt_targets');
      db.exec(`PRAGMA user_version=${initial}`);
    });
  }
}
function withCurrentAuthoring<T>(db: DatabaseSync, seed: () => T): T {
  const initial = version(db);
  if (initial >= 33 || exists(db, 'table', 'run_pins')) return seed();
  const authoring = !(initial >= 31 || exists(db, 'table', 'run_notes'));
  const inputs = exists(db, 'index', 'input_pins_lookup');
  const pins = exists(db, 'table', 'retention_workspace_epochs') && exists(db, 'table', 'output_deletion_intents');
  const before = graph(db);
  const ddl = exists(db, 'table', 'run_events') ? migration031 : migration031.replace(/CREATE INDEX run_events_runtime[^;]*;/, '');
  transaction(db, () => {
    if (authoring) db.exec(ddl);
    if (inputs) db.exec(migration032);
    if (pins) db.exec(migration033);
    db.exec(`PRAGMA user_version=${initial};`);
  });
  const result = seed();
  if (authoring) assert(!db.prepare('SELECT 1 FROM run_notes LIMIT 1').get(), 'Predecessor seed cannot hold run notes');
  if (inputs) assert(!db.prepare('SELECT 1 FROM input_shapes LIMIT 1').get(), 'Predecessor seed cannot hold input shapes');
  if (pins) assert(!db.prepare('SELECT 1 FROM run_pins LIMIT 1').get(), 'Predecessor seed cannot hold run pins');
  transaction(db, () => {
    if (pins) dropPins(db);
    if (inputs) dropInputMetadata(db);
    if (authoring) dropAuthoring(db);
    db.exec(`PRAGMA user_version=${initial}`);
  });
  assert.deepEqual(graph(db), before, 'Predecessor schema changed while seeding');
  return result;
}

/** Migration 038 changes only this trigger; restore the exact shipped predecessor. */
function restoreRetentionTrigger(db: DatabaseSync): void {
  const old = /CREATE TRIGGER retention_run_update[\s\S]*?END;/.exec(migration025);
  assert(old, 'Missing shipped retention trigger');
  db.exec('DROP TRIGGER retention_run_update;' + old[0]);
}


/** A recorded stop reason cannot be projected; a `null` no-stop proof (039) is dropped by `dropNoStopProof`. */
function assertNoSystemStop(db: DatabaseSync): void {
  assert(
    !db.prepare("SELECT 1 FROM execution_records WHERE json_type(snapshot_json,'$.systemStopReason') NOT IN ('null') LIMIT 1").get(),
    'Cannot project recorded system stop evidence',
  );
}
/** No predecessor of migration 039 could hold the key, so its `null` proof is removed as a predecessor lacked it. */
function dropNoStopProof(db: DatabaseSync): void {
  const proof = "json_type(snapshot_json,'$.systemStopReason')='null'";
  if (!db.prepare(`SELECT 1 FROM execution_records WHERE ${proof} LIMIT 1`).get()) return;
  // The finalized-evidence guard is lifted only for this rewrite and restored from its exact stored SQL.
  const guard = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='finalized_execution'").get();
  assert(typeof guard?.sql === 'string', 'Missing finalized execution guard');
  db.exec(`DROP TRIGGER finalized_execution;
    UPDATE execution_records SET snapshot_json=json_remove(snapshot_json,'$.systemStopReason') WHERE ${proof};
    ${guard.sql};`);
}

function restoreOutputFinalization(db: DatabaseSync): void {
  db.exec(`DROP VIEW output_finalization_evidence;${finalProjection}
    DROP TRIGGER output_header_update;${headerGuards.slice(headerGuards.indexOf('CREATE TRIGGER output_header_update'))}`);
}

function dropStoppedHistory(db: DatabaseSync): void {
  assert(!db.prepare('SELECT 1 FROM execution_stopped_history LIMIT 1').get(), 'Cannot discard stopped history');
  db.exec('DROP TABLE execution_stopped_history');
}

/** The caller restores the older source evidence view in the same transaction. */
function dropSourceStoppedHistory(db: DatabaseSync): void {
  assert(!db.prepare('SELECT 1 FROM execution_source_stopped_history LIMIT 1').get(),
    'Cannot project fixture with source stopped history');
  db.exec('DROP TABLE execution_source_stopped_history');
}

/** Recorded cancellation sources can never be rewound; the caller owns the transaction. */
function dropCancellationSource(db: DatabaseSync): void {
  assert(!db.prepare('SELECT 1 FROM export_jobs WHERE cancelled_by IS NOT NULL LIMIT 1').get(),
    'Cannot project recorded cancellation source');
  db.exec('DROP INDEX exports_revision_ready;DROP TRIGGER exports_cancelled_by;ALTER TABLE export_jobs DROP COLUMN cancelled_by');
}

/** Migration 044 only widened the input identity guard; restore the migration 003 trigger. */
function restoreInputIdentity(db: DatabaseSync): void {
  const original = /CREATE TRIGGER inputs_identity [\s\S]*?(?=CREATE TRIGGER inputs_release)/.exec(inputLifecycleGuards)?.[0];
  assert(original, 'Missing migration 003 input identity guard');
  db.exec(`DROP TRIGGER inputs_identity;${original}`);
}

/** Guards that later migrations only widened (047, 050), restored newest first. */
function restoreLaterGuards(db: DatabaseSync, initial: number): void {
  if (initial >= 50) restoreRetiredWorkspaceGuards(db);
  restoreRunNoteRetention(db);
}

/** Migration 050 only added retired-workspace exceptions; restore the 015 and 033 guards (044 is restored below). */
function restoreRetiredWorkspaceGuards(db: DatabaseSync): void {
  const exportGuard = /CREATE TRIGGER export_input_retained [\s\S]*?END;/.exec(exportGuards)?.[0];
  const pinGuard = /CREATE TRIGGER run_pin_delete [\s\S]*?END;/.exec(migration033)?.[0];
  assert(exportGuard && pinGuard, 'Missing migration 015 or 033 guard');
  db.exec(`DROP TRIGGER export_input_retained;${exportGuard}DROP TRIGGER run_pin_delete;${pinGuard}`);
}

/** Migration 047 only let settlement purge a noted Run; restore the migration 031 note guard. */
function restoreRunNoteRetention(db: DatabaseSync): void {
  const original = /CREATE TRIGGER run_notes_retained [^\n]*/.exec(migration031)?.[0];
  assert(original, 'Missing migration 031 run note guard');
  const added = ['settlement_run_notes_insert', 'settlement_run_notes_update', 'settlement_history_note_grams_delete',
    'settlement_history_note_grams_insert', 'settlement_history_note_grams_update'];
  db.exec(`DROP TRIGGER run_notes_retained;${original}${added.map((name) => `DROP TRIGGER ${name};`).join('')}`);
}

/** Migration 045 only admits an advisory wait in the header; a recorded one cannot be rewound. */
function assertNoAdmissionWait(db: DatabaseSync): void {
  assert(
    !db.prepare("SELECT 1 FROM execution_records WHERE json_type(snapshot_json,'$.admissionWait') IS NOT NULL LIMIT 1").get(),
    'Cannot project recorded admission wait',
  );
}

function dropOutputHistory(db: DatabaseSync, initial: number): void {
    dropEventClosures(db, initial);
    if (initial >= 47) restoreLaterGuards(db, initial);
    if (initial >= 46) db.exec('DROP TABLE attempt_targets');
    if (initial >= 45) assertNoAdmissionWait(db);
    if (initial >= 44) restoreInputIdentity(db);
    if (initial >= 43) dropCancellationSource(db);
    if (initial >= 42) dropSourceStoppedHistory(db);
    if (initial >= 41) dropStoppedHistory(db);
    if (initial >= 40) db.exec(`DROP VIEW output_absence_evidence;${absentProjection}`);
    if (initial >= 39) {
      restoreOutputFinalization(db);
      dropNoStopProof(db);
    }
}
/** Migration 049: a recorded event closure can never be rewound; the older steps rebuild both views. */
function dropEventClosures(db: DatabaseSync, initial: number): void {
  if (initial < 49) return;
  assert(!db.prepare('SELECT 1 FROM event_closures LIMIT 1').get(), 'Cannot project a recorded event closure');
  const [, after] = migration042.split('DROP VIEW output_finalization_evidence;');
  const finalization = after!.split('CREATE TRIGGER source_stopped_history_insert')[0]!;
  db.exec(`DROP VIEW output_finalization_evidence;${finalization}DROP VIEW output_absence_evidence;${stoppedHistoryProjection}
DROP TABLE event_closures;`);
}
