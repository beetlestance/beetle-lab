/**
 * Decision 044's marker in Postgres (plan P6): one row naming the installation whose metadata the
 * database holds, written by setup in the same transaction as the baseline. It sits outside the
 * baseline (`baseline/`), so the schema number and the baseline snapshots stay as they are; the
 * store move skips it, since each target gets its own. `operation_id` is the store move that
 * created the database, or NULL for a fresh setup; a move resumes only over its own database.
 */
export const MARKER_TABLE = 'beetle_installation';

const UUID = `'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`;

export const markerSql = `
CREATE TABLE ${MARKER_TABLE} (
 id bigint PRIMARY KEY CHECK(id=1),
 installation_id text NOT NULL CHECK(installation_id ~ ${UUID}),
 operation_id text CHECK(operation_id IS NULL OR operation_id ~ ${UUID}));
`;

export const insertMarkerSql = `INSERT INTO ${MARKER_TABLE}(id,installation_id,operation_id) VALUES(1,$1::text,$2::text)`;

export interface InstallationMarker {
  readonly installationId: string;
  readonly operationId: string | null;
}

/** The marker row read through a native query; undefined when the table or its row is missing. */
export function readMarker(query: (sql: string) => readonly Record<string, unknown>[]): InstallationMarker | undefined {
  const present = query(`SELECT to_regclass('${MARKER_TABLE}') IS NOT NULL AS present`)[0]?.present;
  if (present !== 1) return undefined;
  const row = query(`SELECT installation_id, operation_id FROM ${MARKER_TABLE} WHERE id=1`)[0];
  if (!row || typeof row.installation_id !== 'string') return undefined;
  return {
    installationId: row.installation_id,
    operationId: typeof row.operation_id === 'string' ? row.operation_id : null,
  };
}
