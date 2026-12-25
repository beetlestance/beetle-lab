import { checkHistoricalNative } from './historical-native.js';
import { metadataSchemaNumber, readOnlyConnection } from './cold-inspection/dialect.js';
import { markHistorical } from './historical.js';
import { migration032 } from './migration032.js';
import { registerStoppedHistory } from './output-absence/stopped-history.js';
import { migration043 } from './migration043.js';
import { migration044 } from './migration044.js';
import { migration045 } from './migration045.js';
import { migration046 } from './migration046.js';
import { migration047 } from './migration047.js';
import { migration049 } from './migration049.js';
import { migration050 } from './migration050.js';
import { migration051 } from './migration051.js';
import { migration052 } from './migration052.js';
import { migration053 } from './migration053.js';
import { migration054 } from './migration054.js';
import { migration055 } from './migration055.js';
import { migration056 } from './migration056.js';
import { migration057 } from './migration057.js';
import { migration058 } from './migration058.js';
import { migrate059 } from './migration059.js';
import { migration060 } from './migration060.js';
import { migration061 } from './migration061.js';
import { migration062 } from './migration062.js';
import { migrate063 } from './migration063.js';
import { migration064 } from './migration064.js';
import { migration065 } from './migration065.js';
import { migration066 } from './migration066.js';
import { migration067 } from './migration067.js';
import { migration068 } from './migration068.js';
import { migration069 } from './migration069.js';
import { migration070 } from './migration070.js';
import { migrate071 } from './migration071.js';
import { migration074 } from './migration074.js';
import { migration075 } from './migration075.js';
import { migration073 } from './migration073.js';
import { migration072 } from './migration072.js';
import { migrate048 } from './migration048.js';
import { migration042 } from './migration042.js';
import { registerSourceStoppedHistory } from './output-finalization/stopped-history.js';
import { migration041 } from './migration041.js';
import { migration040 } from './migration040.js';
import { migration039 } from './migration039.js';
import { migration038 } from './migration038.js';
import { migration037 } from './migration037.js';
import { migration036 } from './migration036.js';
import { migration035 } from './migration035.js';
import { migration034 } from './migration034.js';
import { migration031 } from './migration031.js';
import { migration033 } from './migration033.js';
import { migration030 } from './migration030.js';
import { migration029 } from './migration029.js';
import { migration028 } from './migration028.js';
import { migration027 } from './migration027.js';
import { migration026 } from './migration026.js';
import { migrate025 } from './migration025.js';
import { registerRetentionAccounting } from './retention-accounting-guard/index.js';
import { migration024 } from './migration024.js';
import { registerBackendSettlement } from './backend-settlement-guard/index.js';
import { transaction } from './transaction.js';
import { migration023 } from './migration023.js';
import { registerCleanupAckValidation } from './cleanup-ack-guard/index.js';
import { migration022 } from './migration022.js';
import { migration021 } from './migration021.js';
import { migrate020 } from './migration020.js';
import { registerSearchFold } from './run-search-fold.js';
import { migration019 } from './migration019.js';
import { migration018 } from './migration018.js';
import { registerHistoryValidation } from './run-history/values.js';
import { migration017 } from './migration017.js';
import { migration016 } from './migration016.js';
import { migration015 } from './migration015.js';
import { migration014 } from './migration014.js';
import { migration013 } from './migration013.js';
import { migration012 } from './migration012.js';
import { registerAbsenceValidation } from './output-absence/values.js';
import { migration011 } from './migration011.js';
import { migration010 } from './migration010.js';
import { migration009 } from './migration009.js';
import { migrate008 } from './migration008.js';
import { migration006 } from './migration006.js';
import { migration007 } from './migration007.js';
import { migration005 } from './migration005.js';
import { migration004 } from './migration004.js';
import { migrate003 } from './migration003.js';
import { migration002 } from './migration002.js';
import { DatabaseSync } from 'node:sqlite';
import type { SqlConnection } from './connection.js';
import { StorageError } from './protocol.js';

export const METADATA_SCHEMA_VERSION = 75;

// Application migration 001; independent of the agent journal schema.
export const migration001 = `
CREATE TABLE organizations (
 id TEXT PRIMARY KEY CHECK(id=lower(id)), version INTEGER NOT NULL CHECK(version>=1),
 name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE);
CREATE TABLE workspaces (
 id TEXT PRIMARY KEY CHECK(id=lower(id)), organization_id TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>=1), name TEXT NOT NULL, folded_name TEXT NOT NULL,
 root_folder_id TEXT NOT NULL UNIQUE, UNIQUE(id,organization_id), UNIQUE(organization_id,folded_name),
 FOREIGN KEY(organization_id) REFERENCES organizations(id),
 FOREIGN KEY(root_folder_id,organization_id,id) REFERENCES folders(id,organization_id,workspace_id)
 DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE folders (
 id TEXT PRIMARY KEY CHECK(id=lower(id)), organization_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
 parent_id TEXT, version INTEGER NOT NULL CHECK(version>=1), name TEXT NOT NULL, folded_name TEXT NOT NULL,
 UNIQUE(id,organization_id,workspace_id), UNIQUE(organization_id,workspace_id,parent_id,folded_name),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id),
 FOREIGN KEY(parent_id,organization_id,workspace_id) REFERENCES folders(id,organization_id,workspace_id));
CREATE UNIQUE INDEX folders_one_root ON folders(organization_id,workspace_id) WHERE parent_id IS NULL;
CREATE INDEX folders_children ON folders(organization_id,workspace_id,parent_id,id);
CREATE INDEX folders_page ON folders(organization_id,workspace_id,id);
CREATE INDEX workspaces_page ON workspaces(organization_id,id);
CREATE TRIGGER workspaces_root_immutable BEFORE UPDATE OF root_folder_id ON workspaces
WHEN NEW.root_folder_id IS NOT OLD.root_folder_id BEGIN
 SELECT RAISE(ABORT,'root identity immutable'); END;
CREATE TRIGGER folders_root_insert BEFORE INSERT ON folders BEGIN
 SELECT CASE WHEN ((NEW.parent_id IS NULL) !=
 (NEW.id=(SELECT root_folder_id FROM workspaces WHERE id=NEW.workspace_id AND organization_id=NEW.organization_id)))
 THEN RAISE(ABORT,'root invariant') END; END;
CREATE TRIGGER folders_root_update BEFORE UPDATE ON folders BEGIN
 SELECT CASE WHEN ((NEW.parent_id IS NULL) !=
 (NEW.id=(SELECT root_folder_id FROM workspaces WHERE id=NEW.workspace_id AND organization_id=NEW.organization_id)))
 THEN RAISE(ABORT,'root invariant') END; END;
CREATE TABLE settings (
 scope_key TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE CHECK(id=lower(id)), kind TEXT NOT NULL,
 organization_id TEXT, workspace_id TEXT, version INTEGER NOT NULL CHECK(version>=1),
 value_json TEXT NOT NULL CHECK(length(CAST(value_json AS BLOB))<=32768),
 CHECK((kind='installation' AND organization_id IS NULL AND workspace_id IS NULL AND scope_key='installation') OR
 (kind='organization' AND organization_id IS NOT NULL AND workspace_id IS NULL AND scope_key='organization:'||organization_id) OR
 (kind='workspace' AND organization_id IS NOT NULL AND workspace_id IS NOT NULL AND scope_key='workspace:'||organization_id||':'||workspace_id)),
 FOREIGN KEY(organization_id) REFERENCES organizations(id),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id));
CREATE TABLE receipts (
 scope_key TEXT NOT NULL, request_id TEXT NOT NULL CHECK(request_id=lower(request_id)),
 digest TEXT NOT NULL, result_json TEXT NOT NULL CHECK(length(CAST(result_json AS BLOB))<=65536),
 PRIMARY KEY(scope_key,request_id));
PRAGMA user_version=1;
`;

export { transaction } from './transaction.js';

export function initialize(path: string, onProgress: () => void = () => undefined): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: 100, enableForeignKeyConstraints: true, defensive: true });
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
    if (typeof version !== 'number' || version > METADATA_SCHEMA_VERSION) throw new StorageError('schema_newer');
    onProgress();
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY;');
    registerConnection(db);
    onProgress();
    applyMigrations(db, version, onProgress);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Each schema step retains its own atomic boundary and original version ordering.
 * `onProgress` runs after each commit; the parent renews its no-progress startup
 * deadline on it (decision 041).
 */
function applyMigrations(db: DatabaseSync, version: number, onProgress: () => void): void {
  const steps: readonly (() => void)[] = [
    () => db.exec(migration001),
    () => db.exec(migration002),
    () => migrate003(db),
    () => db.exec(migration004),
    () => db.exec(migration005),
    () => db.exec(migration006),
    () => db.exec(migration007),
    () => migrate008(db),
    () => db.exec(migration009),
    () => db.exec(migration010),
    () => db.exec(migration011),
    () => db.exec(migration012),
    () => db.exec(migration013),
    () => db.exec(migration014),
    () => db.exec(migration015),
    () => db.exec(migration016),
    () => db.exec(migration017),
    () => db.exec(migration018),
    () => db.exec(migration019),
    () => migrate020(db),
    () => db.exec(migration021),
    () => db.exec(migration022),
    () => db.exec(migration023),
    () => db.exec(migration024),
    () => migrate025(db),
    () => db.exec(migration026),
    () => db.exec(migration027),
    () => db.exec(migration028),
    () => db.exec(migration029),
    () => db.exec(migration030),
    () => db.exec(migration031),
    () => db.exec(migration032),
    () => db.exec(migration033),
    () => db.exec(migration034),
    () => db.exec(migration035),
    () => db.exec(migration036),
    () => db.exec(migration037),
    () => db.exec(migration038),
    () => db.exec(migration039),
    () => db.exec(migration040),
    () => db.exec(migration041),
    () => db.exec(migration042),
    () => db.exec(migration043),
    () => db.exec(migration044),
    () => db.exec(migration045),
    () => db.exec(migration046),
    () => db.exec(migration047),
    () => migrate048(db),
    () => db.exec(migration049),
    () => db.exec(migration050),
    () => db.exec(migration051),
    () => db.exec(migration052),
    () => db.exec(migration053),
    () => db.exec(migration054),
    () => db.exec(migration055),
    () => db.exec(migration056),
    () => db.exec(migration057),
    () => db.exec(migration058),
    () => migrate059(db),
    () => db.exec(migration060),
    () => db.exec(migration061),
    () => db.exec(migration062),
    () => migrate063(db),
    () => db.exec(migration064),
    () => db.exec(migration065),
    () => db.exec(migration066),
    () => db.exec(migration067),
    () => db.exec(migration068),
    () => db.exec(migration069),
    () => db.exec(migration070),
    () => migrate071(db),
    () => db.exec(migration072),
    () => db.exec(migration073),
    () => db.exec(migration074),
    () => db.exec(migration075),
  ];
  applyFrom(db, steps, version, onProgress);
}

function applyFrom(db: DatabaseSync, steps: readonly (() => void)[], version: number, onProgress: () => void): void {
  steps.forEach((step, index) => {
    if (version > index) return;
    transaction(db, step);
    onProgress();
  });
}

/** The guard callbacks a connection needs before the Store runs; a Postgres connection records them (P5). */
export function registerConnection(db: SqlConnection): void {
  registerBackendSettlement(db);
  registerStoppedHistory(db);
  registerSourceStoppedHistory(db);
  registerRetentionAccounting(db);
  registerCleanupAckValidation(db);
  registerAbsenceValidation(db);
  registerHistoryValidation(db);
  registerSearchFold(db);
}
/** Exact-schema archive reads only: no initialization, migration, or authority repair. */
export function initializeHistorical(path: string, expectedNativeIdentity?: string): DatabaseSync {
  checkHistoricalNative(path, expectedNativeIdentity);
  const db = new DatabaseSync(path, {
    readOnly: true,
    timeout: 100,
    enableForeignKeyConstraints: true,
    defensive: true,
  });
  try {
    checkHistoricalNative(path, expectedNativeIdentity);
    db.exec(
      'PRAGMA busy_timeout=100; PRAGMA query_only=ON; PRAGMA cache_size=-2048; PRAGMA mmap_size=0; PRAGMA temp_store=MEMORY;',
    );
    if (db.prepare('PRAGMA user_version').get()?.user_version !== METADATA_SCHEMA_VERSION)
      throw new StorageError('schema_newer');
    registerConnection(db);
    markHistorical(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Offline copied database only. Registers real guards; never disables triggers. */
export function scrubHistoricalCredentials(db: SqlConnection): void {
  if (db.prepare('PRAGMA user_version').get()?.user_version !== METADATA_SCHEMA_VERSION)
    throw new StorageError('schema_newer');
  registerConnection(db);
  db.exec('PRAGMA secure_delete=ON; PRAGMA temp_store=FILE; DELETE FROM local_browser_session; VACUUM;');
}

/** Existing exact-schema database under both offline startup leases. No migration or repair. */
/** Plan P7: the same check on either binding (SQLite pragmas, or `beetle_meta` and a writable session). */
export function prepareColdMetadataChange(db: SqlConnection): void {
  if (metadataSchemaNumber(db) !== METADATA_SCHEMA_VERSION || readOnlyConnection(db))
    throw new StorageError('unavailable');
  registerConnection(db);
}
