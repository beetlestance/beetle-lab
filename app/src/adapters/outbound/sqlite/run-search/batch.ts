import type { SqlConnection, SqlInputValue, SqlOutputValue } from '../connection.js';
import type { WorkspaceScope } from '@beetle/contracts/api';

type Row = Record<string, SqlOutputValue>;
export interface Statement {
  sql: string;
  values: SqlInputValue[];
}
export const marks = (count: number): string => Array.from({ length: count }, () => '?').join(',');

/**
 * Bounded per-key statements as one compound read. Each arm keeps its own index order and
 * LIMIT, so the rows read are exactly those of the separate statements; `arm` names the
 * statement a row came from. Callers pass <=256 arms (SQLite allows 500). Portable SQL:
 * every derived table is aliased, as Postgres requires.
 */
export function armsStatement(statements: readonly Statement[]): Statement {
  const sql = statements.map(
    (statement, index) => `SELECT ${index} AS arm,a${index}.* FROM (${statement.sql}) AS a${index}`,
  );
  return { sql: sql.join(' UNION ALL '), values: statements.flatMap((statement) => statement.values) };
}
export function readArms(db: SqlConnection, statements: readonly Statement[]): Row[][] {
  const arms: Row[][] = statements.map(() => []);
  if (statements.length === 0) return arms;
  const compound = armsStatement(statements);
  for (const { arm, ...row } of db.prepare(compound.sql).all(...compound.values)) arms[Number(arm)]!.push(row);
  return arms;
}

/** Rows of one scoped table for the given ids, keyed by their projected id column. */
export function rowsById(
  db: SqlConnection,
  query: { columns: string; table: string; key: string; projected: string },
  scope: WorkspaceScope,
  ids: readonly string[],
): Map<string, Row> {
  const result = new Map<string, Row>();
  if (ids.length === 0) return result;
  const rows = db
    .prepare(
      `SELECT ${query.columns} FROM ${query.table} WHERE organization_id=? AND workspace_id=? AND ${query.key} IN (${marks(ids.length)})`,
    )
    .all(scope.organizationId, scope.workspaceId, ...ids);
  for (const row of rows) if (typeof row[query.projected] === 'string') result.set(row[query.projected] as string, row);
  return result;
}
