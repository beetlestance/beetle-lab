import type { SqlConnection, SqlRow } from '../connection.js';
import type { MetadataUpgradePath } from '../../../../domain/upgrade-checks/index.js';

type Native = SqlConnection & { queryNative(sql: string): SqlRow[] };
const native = (db: SqlConnection): db is Native => typeof (db as Partial<Native>).queryNative === 'function';

/**
 * Decision 071 with decision 067: how `setup upgrade` would migrate this metadata. SQLite rides in
 * the sealed copy; on PostgreSQL the backend's user is setup's, and `CREATE` on the database
 * selects the schema copy, as `canCreateSchema` does for the upgrade itself; without it, in place.
 * One read-only catalog query; nothing is written.
 */
export function metadataUpgradePath(db: SqlConnection): MetadataUpgradePath {
  if (!native(db)) return 'sealed_copy';
  const row = db.queryNative("SELECT has_database_privilege(current_database(), 'CREATE') AS allowed")[0];
  return row?.allowed === 1 ? 'schema_copy' : 'in_place';
}
