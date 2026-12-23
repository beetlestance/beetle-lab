import { validateApi } from '@beetle/contracts/api';
import type { Environment, WorkspaceScope } from '@beetle/contracts/api';
import { requireRule } from '../../../../domain/namespaces/index.js';
import type { EnvironmentSettings } from '../../../../domain/environments/index.js';
import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';
import { lower } from '../input-values.js';
import { storedJson } from '../stored-values.js';
import { ENVIRONMENT_LIMIT } from './limits.js';

const columns = `e.id,e.organization_id,e.workspace_id,e.archived_at,v.version,v.document_json,v.saved_at,v.saved_by`;
const joined = (version: string) =>
  `SELECT ${columns} FROM environments e JOIN environment_versions v ON v.environment_id=e.id AND v.version=${version}
  WHERE e.organization_id=? AND e.workspace_id=?`;

function captured(row: Record<string, unknown>): Environment {
  const parsed = validateApi('Environment', {
    id: row.id,
    scope: { kind: 'workspace', organizationId: row.organization_id, workspaceId: row.workspace_id },
    version: Number(row.version),
    ...(storedJson(row.document_json as string) as EnvironmentSettings),
    archived: row.archived_at !== null,
    updatedAt: row.saved_at,
    updatedBy: row.saved_by,
  });
  if (!parsed.ok) throw new StorageError('unavailable');
  return parsed.value;
}
const owner = (scope: WorkspaceScope) => [lower(scope.organizationId), lower(scope.workspaceId)] as const;

/** The current version, or the one asked for. Another workspace's environment does not exist here. */
export function readEnvironment(db: SqlConnection, scope: WorkspaceScope, id: string, version?: number): Environment {
  const statement = db.prepare(`${joined(version === undefined ? 'e.version' : '?')} AND e.id=?`);
  const row =
    version === undefined
      ? statement.get(...owner(scope), lower(id))
      : statement.get(version, ...owner(scope), lower(id));
  requireRule(row !== undefined, 'not_found');
  return captured(row);
}
export function listEnvironments(db: SqlConnection, scope: WorkspaceScope): Environment[] {
  return db
    .prepare(`${joined('e.version')} AND e.archived_at IS NULL ORDER BY e.folded_name LIMIT ${ENVIRONMENT_LIMIT}`)
    .all(...owner(scope))
    .map(captured);
}
/** The settings part of a stored environment. */
export function settingsOf(environment: Environment): EnvironmentSettings {
  const { name, services, variables, secrets, agentLabel, limits, confirm, adminsOnly } = environment;
  return { name, services, variables, secrets, agentLabel, limits, confirm, adminsOnly };
}
