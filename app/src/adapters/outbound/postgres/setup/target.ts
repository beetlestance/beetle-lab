import { baselineSql, POSTGRES_BASELINE_SCHEMA_VERSION } from '../baseline/index.js';
import type { PostgresConnection } from '../connection.js';
import { insertMarkerSql, markerSql, readMarker } from '../marker.js';
import type { InstallationMarker } from '../marker.js';
import { POSTGRES_MINIMUM_VERSION } from '../worker.js';
import { inTransaction } from './session.js';

/**
 * The database setup is about to write (plan P6). A fresh setup and a store move need an empty
 * database (nothing in the current schema), a PostgreSQL 19 server, and `CREATE` on the schema.
 * A database that holds another installation's marker is `other_installation`; one with this
 * installation's marker is `installed` (an interrupted setup or move ran before); anything else
 * in it is `not_empty`. Nothing is ever dropped or overwritten.
 */
export type PostgresSetupReason = 'server_version' | 'privileges' | 'not_empty' | 'other_installation';
export class PostgresSetupError extends Error {
  constructor(readonly reason: PostgresSetupReason) {
    super('Postgres metadata setup refused');
    this.name = 'PostgresSetupError';
  }
}

export type TargetState =
  | { readonly kind: 'empty' }
  | { readonly kind: 'installed'; readonly marker: InstallationMarker; readonly schema: number | null };

type Native = Pick<PostgresConnection, 'queryNative'>;

function serverVersion(db: Native): number {
  return Number(db.queryNative("SELECT current_setting('server_version_num')::integer AS version")[0]?.version);
}

/** Relations, functions and types the current schema holds (none in an empty database). */
function objects(db: Native): number {
  const row = db.queryNative(
    `SELECT (SELECT count(*) FROM pg_class WHERE relnamespace=current_schema()::regnamespace)
      + (SELECT count(*) FROM pg_proc WHERE pronamespace=current_schema()::regnamespace) AS n`,
  )[0];
  return Number(row?.n);
}

function schemaNumber(db: Native): number | null {
  const present = db.queryNative("SELECT to_regclass('beetle_meta') IS NOT NULL AS present")[0]?.present;
  if (present !== 1) return null;
  const version = db.queryNative('SELECT schema_version FROM beetle_meta WHERE id=1')[0]?.schema_version;
  return typeof version === 'number' ? version : null;
}

/** Server floor and the privileges setup needs: `CREATE` on the current schema. */
export function checkTargetServer(db: Native): void {
  const version = serverVersion(db);
  if (!Number.isSafeInteger(version) || version < POSTGRES_MINIMUM_VERSION)
    throw new PostgresSetupError('server_version');
  const create = db.queryNative(
    "SELECT current_schema() IS NOT NULL AND has_schema_privilege(current_schema(), 'CREATE') AS allowed",
  )[0]?.allowed;
  if (create !== 1) throw new PostgresSetupError('privileges');
}

/** What the database holds now, for this installation; refuses anything setup may not use. */
export function inspectTarget(db: Native, installationId: string): TargetState {
  checkTargetServer(db);
  const marker = readMarker((sql) => db.queryNative(sql));
  if (marker) {
    if (marker.installationId !== installationId) throw new PostgresSetupError('other_installation');
    return { kind: 'installed', marker, schema: schemaNumber(db) };
  }
  if (objects(db) !== 0) throw new PostgresSetupError('not_empty');
  return { kind: 'empty' };
}

/** The baseline and the marker, inside the caller's transaction (a store move adds its rows). */
export function createMetadataSchema(db: PostgresConnection, installationId: string, operationId: string | null): void {
  db.execNative(baselineSql());
  db.execNative(markerSql);
  db.queryNative(insertMarkerSql, [installationId, operationId]);
}

/**
 * Fresh setup: the baseline at this release's schema and the marker, in one transaction. A rerun
 * over a database this installation already set up at this schema is accepted as is.
 */
export function installMetadataSchema(db: PostgresConnection, installationId: string): 'created' | 'unchanged' {
  const state = inspectTarget(db, installationId);
  if (state.kind === 'installed') {
    if (state.schema !== POSTGRES_BASELINE_SCHEMA_VERSION || state.marker.operationId !== null)
      throw new PostgresSetupError('not_empty');
    return 'unchanged';
  }
  inTransaction(db, () => createMetadataSchema(db, installationId, null));
  return 'created';
}
