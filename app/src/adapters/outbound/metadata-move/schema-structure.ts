import type { PostgresConnection } from '../postgres/connection.js';
import { MARKER_TABLE } from '../postgres/marker.js';
import { quoted } from './sides.js';

/**
 * The structure of a metadata schema, read from the Postgres catalog so that an upgrade can make its
 * copy exactly as the source stands, whichever release made it; the migration chain then carries the
 * copy to this release. The definitions are read with the source first on `search_path`, where
 * Postgres writes the schema's own names unqualified, and run with the target there instead.
 */
type Native = Pick<PostgresConnection, 'queryNative' | 'execNative'>;

const HERE = 'current_schema()::regnamespace';

const constraints = (types: string): string =>
  `SELECT format('ALTER TABLE %I ADD CONSTRAINT %I %s', c.relname, k.conname, pg_get_constraintdef(k.oid)) AS sql
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
    WHERE k.connamespace=${HERE} AND k.contype IN (${types}) ORDER BY k.oid`;

/** Every statement yields one `sql` column, and runs after those before it. */
const DEFINITIONS: readonly string[] = [
  `SELECT replace(pg_get_functiondef(p.oid),
     'CREATE OR REPLACE FUNCTION '||quote_ident(current_schema())||'.', 'CREATE FUNCTION ') AS sql
    FROM pg_proc p WHERE p.pronamespace=${HERE} ORDER BY p.oid`,
  `SELECT format('CREATE TABLE %I (LIKE %I.%I INCLUDING DEFAULTS INCLUDING GENERATED INCLUDING IDENTITY INCLUDING STORAGE)',
     c.relname, current_schema(), c.relname) AS sql
    FROM pg_class c WHERE c.relnamespace=${HERE} AND c.relkind='r' ORDER BY c.oid`,
  constraints("'c','p','u','x'"),
  `SELECT pg_get_indexdef(i.indexrelid,0,true) AS sql FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid
    WHERE c.relnamespace=${HERE} AND c.relkind='r'
     AND NOT EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conindid=i.indexrelid AND k.contype IN ('p','u','x'))
    ORDER BY i.indexrelid`,
  // A foreign key may lean on a plain unique index, so these follow the indexes.
  constraints("'f'"),
  `SELECT format('CREATE VIEW %I AS %s', c.relname, pg_get_viewdef(c.oid)) AS sql
    FROM pg_class c WHERE c.relnamespace=${HERE} AND c.relkind='v' ORDER BY c.oid`,
  `SELECT pg_get_triggerdef(t.oid,true) AS sql FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    WHERE c.relnamespace=${HERE} AND NOT t.tgisinternal ORDER BY t.oid`,
];

/** The current schema's definitions, in an order that can be run on an empty schema. */
export function schemaStructure(db: Native): string {
  return DEFINITIONS.flatMap((query) => db.queryNative(query).map((row) => `${String(row.sql)};`)).join('\n');
}

/** The tables whose rows an upgrade copies: all but the marker and the schema number, which it writes itself. */
export function carriedTables(db: Native): string[] {
  return db
    .queryNative(`SELECT relname FROM pg_class WHERE relnamespace=${HERE} AND relkind='r' ORDER BY oid`)
    .map((row) => String(row.relname))
    .filter((name) => name !== MARKER_TABLE && name !== 'beetle_meta');
}

/** The schema number the source stands at, for the copy the chain is about to migrate. */
export function copySchemaNumber(db: Native, source: string): void {
  db.execNative(`INSERT INTO beetle_meta SELECT * FROM ${quoted(source)}.beetle_meta`);
}
