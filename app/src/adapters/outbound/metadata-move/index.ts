import type { DatabaseSync } from 'node:sqlite';
import { POSTGRES_BASELINE_SCHEMA_VERSION } from '../postgres/baseline/index.js';
import type { PostgresConnection } from '../postgres/connection.js';
import { readMarker } from '../postgres/marker.js';
import { createMetadataSchema, inspectTarget, PostgresSetupError } from '../postgres/setup/target.js';
import { inTransaction } from '../postgres/setup/session.js';
import { copyTable, digestTable } from './copy.js';
import { mismatched } from './digest.js';
import type { TableDigest } from './digest.js';
import { identityMarks, sameMarks, setIdentityMarks } from './identity.js';
import type { IdentityMark } from './identity.js';
import { MetadataMoveError, postgresSide, sqliteSide } from './sides.js';
import type { MoveSide } from './sides.js';
import { catalogTables, checkSqliteShape } from './tables.js';
import type { MoveTable } from './tables.js';
import {
  createSqliteTarget,
  finishPostgresTarget,
  finishSqliteTarget,
  preparePostgresTarget,
  prepareSqliteTarget,
} from './targets.js';

/**
 * Plan P6: the metadata copy of `setup store move metadata`, in either direction. The source is
 * read in one snapshot; the target is written in one transaction that creates the schema (the
 * Postgres baseline and marker, or the SQLite migration chain), copies every carried table, then
 * verifies each table's row count and digest and the identity marks against the source before it
 * commits. Any difference rolls the whole target back: nothing half-copied is ever committed.
 */
export interface MoveSummary {
  readonly tables: readonly TableDigest[];
  readonly marks: readonly IdentityMark[];
  readonly rows: number;
}
export interface MoveIds {
  readonly installationId: string;
  readonly operationId: string;
}
/** Fault seam for tests: runs after the copy, before the target is verified. */
export interface MoveSeam {
  readonly beforeVerify?: (target: MoveSide) => void;
}

function verified(target: MoveSide, tables: readonly MoveTable[], source: MoveSummary): MoveSummary {
  const copies = tables.map((table) => digestTable(target, table));
  if (mismatched(source.tables, copies).length || !sameMarks(source.marks, identityMarks(target, tables)))
    throw new MetadataMoveError('mismatch');
  return source;
}

function summary(tables: readonly TableDigest[], marks: readonly IdentityMark[]): MoveSummary {
  return Object.freeze({ tables, marks, rows: tables.reduce((sum, table) => sum + table.rows, 0) });
}

function copied(source: MoveSide, target: MoveSide, tables: readonly MoveTable[]): MoveSummary {
  const digests = tables.map((table) => copyTable(source, target, table));
  const marks = identityMarks(source, tables);
  setIdentityMarks(target, tables, marks);
  return summary(digests, marks);
}

function sqliteSnapshot<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN');
  try {
    return work();
  } finally {
    db.exec('COMMIT');
  }
}

/** SQLite to Postgres. A rerun of the same operation over its committed copy re-verifies it. */
export function moveToPostgres(
  source: DatabaseSync,
  target: PostgresConnection,
  ids: MoveIds,
  seam?: MoveSeam,
): MoveSummary {
  const from = sqliteSide(source);
  const to = postgresSide(target);
  const state = inspectTarget(target, ids.installationId);
  if (state.kind === 'installed') {
    if (state.marker.operationId !== ids.operationId || state.schema !== POSTGRES_BASELINE_SCHEMA_VERSION)
      throw new PostgresSetupError('not_empty');
    return sqliteSnapshot(source, () => {
      const tables = catalogTables(to);
      checkSqliteShape(from, tables);
      const expected = summary(
        tables.map((table) => digestTable(from, table)),
        identityMarks(from, tables),
      );
      return verified(to, tables, expected);
    });
  }
  return sqliteSnapshot(source, () =>
    inTransaction(target, () => {
      createMetadataSchema(target, ids.installationId, ids.operationId);
      const tables = catalogTables(to);
      checkSqliteShape(from, tables);
      const prepared = preparePostgresTarget(to, tables);
      const result = copied(from, to, tables);
      seam?.beforeVerify?.(to);
      finishPostgresTarget(to, tables, prepared);
      return verified(to, tables, result);
    }),
  );
}

function copyIntoSqlite(from: MoveSide, db: DatabaseSync, seam?: MoveSeam): MoveSummary {
  const to = sqliteSide(db);
  const tables = catalogTables(from);
  checkSqliteShape(to, tables);
  db.exec('BEGIN IMMEDIATE');
  try {
    const prepared = prepareSqliteTarget(to);
    const result = copied(from, to, tables);
    seam?.beforeVerify?.(to);
    finishSqliteTarget(to, prepared);
    verified(to, tables, result);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Postgres to a new SQLite file at `path` (the caller's temporary name, renamed into place at the
 * switch). The source must be this installation's database; the file is left in rollback-journal
 * mode, one file, for the rename. On failure the caller removes the file.
 */
export function moveToSqlite(source: PostgresConnection, path: string, ids: MoveIds, seam?: MoveSeam): MoveSummary {
  if (readMarker((sql) => source.queryNative(sql))?.installationId !== ids.installationId)
    throw new PostgresSetupError('other_installation');
  const db = createSqliteTarget(path);
  try {
    source.exec('BEGIN');
    let result: MoveSummary;
    try {
      source.execNative('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      result = copyIntoSqlite(postgresSide(source), db, seam);
    } finally {
      source.exec('COMMIT');
    }
    db.exec('PRAGMA journal_mode=DELETE');
    return result;
  } finally {
    db.close();
  }
}

export { MetadataMoveError } from './sides.js';
export { canCreateSchema, copyMetadataSchema, hasSchemaCopy } from './schema-copy.js';
export type { SchemaCopyIds, SchemaCopySeam, SchemaCopySummary } from './schema-copy.js';
export { migrateSchemaInPlace } from './schema-in-place.js';
export type { InPlaceSeam, InPlaceSummary } from './schema-in-place.js';
export type { MoveSide } from './sides.js';
export { MOVE_TABLES } from './tables.js';
export type { TableDigest } from './digest.js';
export type { IdentityMark } from './identity.js';
