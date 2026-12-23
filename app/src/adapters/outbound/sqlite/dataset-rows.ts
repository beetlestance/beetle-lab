import { K6_DATASET_LIMITS } from '@beetle/contracts/engine-config/k6';
import type { SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import type { SqlConnection } from './connection.js';
import { sqlIntegerColumn } from './sql-columns.js';
import { StorageError } from './protocol.js';

/**
 * The engine refuses larger data files while it prepares the run; here the user learns it at the save or the start.
 * Reads the counts taken when the input was published. A file without counts (over the count budget, malformed, or
 * published before they existed) is left to the engine.
 */
export function requireDatasetRows(db: SqlConnection, scope: WorkspaceScope, config: SuiteRevision['config']): void {
  const counts = db.prepare(
    `SELECT ${sqlIntegerColumn('row_count')},${sqlIntegerColumn('column_count', true)} FROM input_shapes
    WHERE organization_id=? AND workspace_id=? AND input_id=?`,
  );
  let cells = 0;
  for (const dataset of config.datasets as { kind: string; input?: { id: string } }[]) {
    if (!dataset.input) continue;
    const row = counts.get(scope.organizationId, scope.workspaceId, dataset.input.id.toLowerCase());
    if (row === undefined) continue;
    const rows = Number(row.row_count);
    const columns = Number(row.column_count ?? 0);
    cells += rows * columns;
    if (rows > K6_DATASET_LIMITS.rows || columns > K6_DATASET_LIMITS.columns || cells > K6_DATASET_LIMITS.cells)
      throw new StorageError('suite_input_rows');
  }
}
