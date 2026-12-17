import type { SqlConnection } from '../connection.js';

/**
 * Cold inspection on either metadata binding (plan P6). The same SQL reads both, through
 * `SqlConnection`; only the two connection facts differ: SQLite's `query_only` and `user_version`
 * pragmas are, on Postgres, a read-only session (`default_transaction_read_only`) and the
 * `beetle_meta` schema number.
 */
const postgres = (db: SqlConnection) => (db as { readonly dialect?: unknown }).dialect === 'postgres';

export function readOnlyConnection(db: SqlConnection): boolean {
  if (!postgres(db)) return db.prepare('PRAGMA query_only').get()?.query_only === 1;
  return db.prepare('SELECT current_setting(?) AS value').get('default_transaction_read_only')?.value === 'on';
}

export function metadataSchemaNumber(db: SqlConnection): number {
  if (!postgres(db)) return Number(db.prepare('PRAGMA user_version').get()?.user_version);
  return Number(db.prepare('SELECT schema_version FROM beetle_meta WHERE id=1').get()?.schema_version);
}
