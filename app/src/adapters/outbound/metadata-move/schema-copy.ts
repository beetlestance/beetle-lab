import type { PostgresConnection } from '../postgres/connection.js';
import { insertMarkerSql, MARKER_TABLE, readMarker } from '../postgres/marker.js';
import { POSTGRES_BASELINE_SCHEMA_VERSION } from '../postgres/baseline/index.js';
import { runPostgresMigrations } from '../postgres/migrations.js';
import { inTransaction } from '../postgres/setup/session.js';
import { PostgresSetupError } from '../postgres/setup/target.js';
import { digestTable } from './copy.js';
import { mismatched } from './digest.js';
import type { TableDigest } from './digest.js';
import { identityMarks, sameMarks, setIdentityMarks } from './identity.js';
import type { IdentityMark } from './identity.js';
import { MetadataMoveError, postgresSide, quoted } from './sides.js';
import type { MoveSide } from './sides.js';
import { carriedTables, copySchemaNumber, schemaStructure } from './schema-structure.js';
import { catalogTables, keepIdentity } from './tables.js';
import type { MoveTable } from './tables.js';
import { finishPostgresTarget, preparePostgresTarget } from './targets.js';

/**
 * Plan P7: an upgrade's copy of the metadata schema, server-side, inside one database (decision
 * 044). The session opens on the bound schema (the source). One transaction drops this
 * installation's older upgrade schemas, creates `beetle_<operation>` with the source's structure and a
 * marker naming the operation, copies every carried table with `INSERT … SELECT`, carries the
 * identity marks, verifies each table's row count and digest and the marks against the source,
 * then migrates the copy, and only then commits. Any difference rolls it all back; the source is
 * never written. A rerun over a committed copy of the same operation checks it again.
 *
 * The copy starts at the source's schema number, whichever release made it (`schema-structure.ts`), so
 * it is verified like for like and `migrateCopy` runs the chain (`postgres/migrations.ts`) on it. Without
 * `CREATE` the upgrade migrates the bound schema in place instead (`schema-in-place.ts`).
 */
export interface SchemaCopyIds {
  readonly installationId: string;
  readonly operationId: string;
  /** `beetle_<operation>`: the caller's name for the copy. */
  readonly target: string;
}
export interface SchemaCopySummary {
  readonly source: string;
  readonly target: string;
  readonly tables: readonly TableDigest[];
  readonly marks: readonly IdentityMark[];
  readonly rows: number;
  /** Older upgrade schemas of this installation removed before the copy. */
  readonly dropped: readonly string[];
}
export interface SchemaCopySeam {
  readonly beforeVerify?: (target: MoveSide) => void;
}
type Native = Pick<PostgresConnection, 'queryNative' | 'execNative'>;

/** Upgrade schemas are `beetle_` and 32 hex digits; nothing else is ever created or dropped. */
const UPGRADE_SCHEMA = /^beetle_[0-9a-f]{32}$/u;

export function currentSchema(db: Native): string {
  const name = db.queryNative('SELECT current_schema() AS name')[0]?.name;
  if (typeof name !== 'string') throw new PostgresSetupError('privileges');
  return name;
}

export function schemaVersion(db: Native): number | null {
  if (db.queryNative("SELECT to_regclass('beetle_meta') IS NOT NULL AS present")[0]?.present !== 1) return null;
  const version = db.queryNative('SELECT schema_version FROM beetle_meta WHERE id=1')[0]?.schema_version;
  return typeof version === 'number' ? version : null;
}

/** The marker's installation in schema `name`, or undefined when it holds none. */
function markerIn(db: Native, name: string): { installationId: string; operationId: string | null } | undefined {
  const table = `${quoted(name)}.${MARKER_TABLE}`;
  if (db.queryNative('SELECT to_regclass($1::text) IS NOT NULL AS present', [table])[0]?.present !== 1)
    return undefined;
  const row = db.queryNative(`SELECT installation_id, operation_id FROM ${table} WHERE id=1`)[0];
  if (typeof row?.installation_id !== 'string') return undefined;
  return {
    installationId: row.installation_id,
    operationId: typeof row.operation_id === 'string' ? row.operation_id : null,
  };
}

function schemaExists(db: Native, name: string): boolean {
  return db.queryNative('SELECT to_regnamespace($1::text) IS NOT NULL AS present', [name])[0]?.present === 1;
}

/** Drops this installation's upgrade schemas other than `keep`; another installation's are left alone. */
function pruneUpgradeSchemas(db: Native, installationId: string, keep: readonly string[]): string[] {
  const names = db
    .queryNative("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'beetle\\_%' ORDER BY 1")
    .map((row) => String(row.nspname))
    .filter((name) => UPGRADE_SCHEMA.test(name) && !keep.includes(name));
  const dropped = names.filter((name) => markerIn(db, name)?.installationId === installationId);
  for (const name of dropped) db.execNative(`DROP SCHEMA ${quoted(name)} CASCADE`);
  return dropped;
}

/** Plan P7's migration of the copy, from the source's schema number to this release's. */
function migrateCopy(db: Native, from: number): void {
  if (schemaVersion(db) !== from) throw new MetadataMoveError('shape');
  runPostgresMigrations(db, from);
}

function sourceSummary(side: MoveSide, tables: readonly MoveTable[]) {
  return { tables: tables.map((table) => digestTable(side, table)), marks: identityMarks(side, tables) };
}

function verify(target: MoveSide, tables: readonly MoveTable[], expected: ReturnType<typeof sourceSummary>): void {
  const copies = tables.map((table) => digestTable(target, table));
  if (mismatched(expected.tables, copies).length || !sameMarks(expected.marks, identityMarks(target, tables)))
    throw new MetadataMoveError('mismatch');
}

function useSchema(db: Native, name: string): void {
  db.execNative(`SET LOCAL search_path TO ${quoted(name)}`);
}

function copyTables(db: Native, source: string, tables: readonly MoveTable[]): void {
  for (const table of tables) {
    const columns = table.columns.map((column) => quoted(column.name)).join(',');
    const into = `${quoted(table.name)}(${columns})${keepIdentity({ dialect: 'postgres' }, table)}`;
    db.execNative(`INSERT INTO ${into} SELECT ${columns} FROM ${quoted(source)}.${quoted(table.name)}`);
  }
}

interface Copying {
  readonly db: PostgresConnection;
  readonly ids: SchemaCopyIds;
  readonly source: string;
  readonly version: number;
  readonly seam: SchemaCopySeam | undefined;
}

function createCopy(run: Copying, tables: readonly MoveTable[], expected: ReturnType<typeof sourceSummary>): void {
  const { db, ids, source } = run;
  const side = postgresSide(db);
  const structure = schemaStructure(db);
  db.execNative(`CREATE SCHEMA ${quoted(ids.target)}`);
  useSchema(db, ids.target);
  db.execNative(structure);
  db.queryNative(insertMarkerSql, [ids.installationId, ids.operationId]);
  copySchemaNumber(db, source);
  const targetTables = catalogTables(side, carriedTables(db));
  if (JSON.stringify(targetTables) !== JSON.stringify(tables)) throw new MetadataMoveError('shape');
  const prepared = preparePostgresTarget(side, tables);
  copyTables(db, source, tables);
  setIdentityMarks(side, tables, expected.marks);
  run.seam?.beforeVerify?.(side);
  finishPostgresTarget(side, tables, prepared);
  verify(side, tables, expected);
  migrateCopy(db, run.version);
}

/** A committed copy was verified before it was migrated; migrated rows no longer compare with an older source's. */
function checkCommittedCopy(run: Copying, tables: readonly MoveTable[], expected: ReturnType<typeof sourceSummary>) {
  const { db, ids } = run;
  if (!hasSchemaCopy(db, ids.target, ids)) throw new PostgresSetupError('not_empty');
  useSchema(db, ids.target);
  if (schemaVersion(db) !== POSTGRES_BASELINE_SCHEMA_VERSION) throw new MetadataMoveError('shape');
  if (run.version === POSTGRES_BASELINE_SCHEMA_VERSION) verify(postgresSide(db), tables, expected);
}

function summary(run: Copying, expected: ReturnType<typeof sourceSummary>, dropped: string[]): SchemaCopySummary {
  const rows = expected.tables.reduce((sum, table) => sum + table.rows, 0);
  return Object.freeze({ source: run.source, target: run.ids.target, ...expected, rows, dropped });
}

/** The copy of the bound schema into `ids.target`, verified; see the module comment. */
export function copyMetadataSchema(
  db: PostgresConnection,
  ids: SchemaCopyIds,
  seam?: SchemaCopySeam,
): SchemaCopySummary {
  if (!UPGRADE_SCHEMA.test(ids.target)) throw new MetadataMoveError('shape');
  return inTransaction(db, () => {
    const source = currentSchema(db);
    if (source === ids.target) throw new PostgresSetupError('not_empty');
    if (readMarker((sql) => db.queryNative(sql))?.installationId !== ids.installationId)
      throw new PostgresSetupError('other_installation');
    const version = schemaVersion(db);
    if (version === null) throw new MetadataMoveError('shape');
    const run: Copying = { db, ids, source, version, seam };
    const side = postgresSide(db);
    const tables = catalogTables(side, carriedTables(db));
    const expected = sourceSummary(side, tables);
    if (schemaExists(db, ids.target)) {
      checkCommittedCopy(run, tables, expected);
      return summary(run, expected, []);
    }
    const dropped = pruneUpgradeSchemas(db, ids.installationId, [source, ids.target]);
    createCopy(run, tables, expected);
    return summary(run, expected, dropped);
  });
}

/** Whether `name` holds a committed copy for this installation's `operationId` (resume check). */
export function hasSchemaCopy(db: Native, name: string, ids: Omit<SchemaCopyIds, 'target'>): boolean {
  const marker = schemaExists(db, name) ? markerIn(db, name) : undefined;
  return marker?.installationId === ids.installationId && marker.operationId === ids.operationId;
}

/** Plan P7 preflight: the session's database lets setup create the copy's schema. */
export function canCreateSchema(db: Native): boolean {
  return db.queryNative("SELECT has_database_privilege(current_database(), 'CREATE') AS allowed")[0]?.allowed === 1;
}
