import type { SuiteEnvironments, SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import { K6_INPUT_TOTAL_BYTES, k6InputBytes } from '@beetle/contracts/engine-config/k6';
import { partIssues, prunedPart } from '../../../domain/environments/index.js';
import { chooseFiles } from '../../../domain/environments/files.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import type { SqlConnection } from './connection.js';
import { requireDatasetRows } from './dataset-rows.js';
import { lower } from './input-values.js';
import { StorageError } from './protocol.js';

type Config = SuiteRevision['config'];

/** An environment the suite newly names must be one of this workspace's, and not archived. */
function requireEnvironments(
  db: SqlConnection,
  scope: WorkspaceScope,
  part: SuiteEnvironments,
  previous: SuiteEnvironments | undefined,
): void {
  const kept = new Set(previous?.environments.map((entry) => entry.environmentId.toLowerCase()));
  const find = db.prepare('SELECT archived_at FROM environments WHERE organization_id=? AND workspace_id=? AND id=?');
  for (const entry of part.environments) {
    const id = lower(entry.environmentId);
    const row = find.get(lower(scope.organizationId), lower(scope.workspaceId), id);
    requireRule(row !== undefined, 'not_found');
    requireRule(row.archived_at === null || kept.has(id), 'conflict');
  }
}
/**
 * The environment part of a new revision: what was sent, nothing when `null` was sent, and otherwise the current
 * revision's part without what the new shared setup no longer has.
 */
export function revisionPart(
  db: SqlConnection,
  scope: WorkspaceScope,
  config: Config,
  sent: SuiteEnvironments | null | undefined,
  previous: SuiteEnvironments | undefined,
): SuiteEnvironments | undefined {
  if (sent === null) return undefined;
  if (sent === undefined) return previous && prunedPart(config, previous);
  requireRule(partIssues(config, sent).length === 0);
  requireEnvironments(db, scope, sent, previous);
  return sent;
}
/** Each environment's files are held to the same size and row limits as the shared ones. */
export function requireEnvironmentInputs(
  db: SqlConnection,
  scope: WorkspaceScope,
  config: Config,
  part: SuiteEnvironments | undefined,
): void {
  for (const entry of part?.environments ?? []) {
    const files = chooseFiles(entry, config.datasets as { id: string }[], config.requests as { id: string }[]);
    const chosen = { ...config, datasets: files.datasets, requests: files.requests };
    if (k6InputBytes(chosen) > K6_INPUT_TOTAL_BYTES) throw new StorageError('suite_input_total');
    requireDatasetRows(db, scope, chosen);
  }
}
