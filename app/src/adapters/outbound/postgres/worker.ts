import { StorageError } from '../sqlite/protocol.js';
import { StorageLatency } from '../sqlite/storage-latency.js';
import { POSTGRES_BASELINE_SCHEMA_VERSION } from './baseline/index.js';
import type { PostgresConnectionSettings } from './bridge-protocol.js';
import { PostgresConnection } from './connection.js';
import { readMarker } from './marker.js';

/**
 * Opens the metadata connection on Postgres inside the metadata worker (plan P5, decision 044).
 * The helper has connected, configured `application_name`, `statement_timeout` and TLS, and holds
 * the installation's session advisory lock (a second backend gets `owned`). This then refuses a
 * server below the PostgreSQL 19 floor, and reads `beetle_meta`: a newer schema is `schema_newer`,
 * as SQLite's `user_version`; an older or missing one is `unavailable`, since creating and
 * upgrading the schema belong to setup (P6) and the upgrade (P7), never to a start.
 */
export interface PostgresMetadataLocation {
  readonly settings: PostgresConnectionSettings;
  /** The bundled helper, `postgres-helper.js`, beside the metadata worker. */
  readonly helperUrl: string;
  /** The bound installation: its marker row must name it (P6), else `conflict`. */
  readonly installationId?: string;
}

/** PostgreSQL 19 or later (decision 044's support matrix). */
export const POSTGRES_MINIMUM_VERSION = 190000;

/** A statement slower than `STORAGE_SLOW_MS` logs `storage_slow`, as a slow operation does. */
function statementTiming(): (ms: number) => void {
  const latency = new StorageLatency('metadata');
  return (ms) => latency.completed('postgres_statement', latency.now() - ms);
}

/** The schema number the installation's database holds, checked against this release's baseline. */
export function checkSchema(db: PostgresConnection): void {
  const server = Number(db.prepare('SELECT current_setting(?)::integer AS version').get('server_version_num')?.version);
  if (!Number.isSafeInteger(server) || server < POSTGRES_MINIMUM_VERSION) throw new StorageError('unavailable');
  const present = db.prepare("SELECT to_regclass('beetle_meta') IS NOT NULL AS present").get()?.present;
  if (present !== 1) throw new StorageError('unavailable');
  const version = db.prepare('SELECT schema_version FROM beetle_meta WHERE id=1').get()?.schema_version;
  if (typeof version !== 'number') throw new StorageError('unavailable');
  if (version > POSTGRES_BASELINE_SCHEMA_VERSION) throw new StorageError('schema_newer');
  if (version < POSTGRES_BASELINE_SCHEMA_VERSION) throw new StorageError('unavailable');
}

/** Decision 044: the database setup created for this installation, by its marker row. */
export function checkMarker(db: PostgresConnection, installationId: string): void {
  if (readMarker((sql) => db.queryNative(sql))?.installationId !== installationId) throw new StorageError('conflict');
}

export function openPostgresMetadata(location: PostgresMetadataLocation, onProgress: () => void): PostgresConnection {
  onProgress();
  const db = new PostgresConnection(
    { helperUrl: new URL(location.helperUrl), settings: location.settings },
    statementTiming(),
  );
  try {
    onProgress();
    checkSchema(db);
    if (location.installationId !== undefined) checkMarker(db, location.installationId);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
