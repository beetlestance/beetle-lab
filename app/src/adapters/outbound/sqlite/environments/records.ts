import { validateApi } from '@beetle/contracts/api';
import type { Environment, LocalValues } from '@beetle/contracts/api';
import { requireRule } from '../../../../domain/namespaces/index.js';
import type { EnvironmentSettings, SecretReference } from '../../../../domain/environments/index.js';
import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';
import { lower } from '../input-values.js';
import { storedJson } from '../stored-values.js';
import { ENVIRONMENT_LIMIT } from './limits.js';

const columns = `e.id,e.organization_id,e.archived_at,v.version,v.document_json,v.saved_at,v.saved_by`;
const joined = (version: string) =>
  `SELECT ${columns} FROM environments e JOIN environment_versions v ON v.environment_id=e.id AND v.version=${version}
  WHERE e.organization_id=?`;

function captured(row: Record<string, unknown>): Environment {
  const parsed = validateApi('Environment', {
    id: row.id,
    scope: { kind: 'organization', organizationId: row.organization_id },
    version: Number(row.version),
    ...(storedJson(row.document_json as string) as EnvironmentSettings),
    archived: row.archived_at !== null,
    updatedAt: row.saved_at,
    updatedBy: row.saved_by,
  });
  if (!parsed.ok) throw new StorageError('unavailable');
  return parsed.value;
}
/** The current version, or the one asked for. Another organization's environment does not exist here. */
export function readEnvironment(db: SqlConnection, organizationId: string, id: string, version?: number): Environment {
  const statement = db.prepare(`${joined(version === undefined ? 'e.version' : '?')} AND e.id=?`);
  const row =
    version === undefined
      ? statement.get(lower(organizationId), lower(id))
      : statement.get(version, lower(organizationId), lower(id));
  requireRule(row !== undefined, 'not_found');
  return captured(row);
}
export function listEnvironments(db: SqlConnection, organizationId: string): Environment[] {
  return db
    .prepare(`${joined('e.version')} AND e.archived_at IS NULL ORDER BY e.folded_name LIMIT ${ENVIRONMENT_LIMIT}`)
    .all(lower(organizationId))
    .map(captured);
}
/** The settings part of a stored environment. */
export function settingsOf(environment: Environment): EnvironmentSettings {
  const { name, type, agent, limits, adminsOnly, confirm, personalAgents, values, secrets } = environment;
  return { name, type, agent, limits, adminsOnly, confirm, personalAgents, values, secrets };
}
export interface WorkspaceAdditions {
  readonly version: number;
  readonly values: string;
  readonly secrets: SecretReference[];
}
export function readWorkspaceValues(db: SqlConnection, environmentId: string, workspaceId: string): WorkspaceAdditions {
  const row = db
    .prepare('SELECT version,document_json FROM environment_workspace_values WHERE environment_id=? AND workspace_id=?')
    .get(lower(environmentId), lower(workspaceId));
  if (!row) return { version: 0, values: '', secrets: [] };
  const document = storedJson(row.document_json as string) as Omit<WorkspaceAdditions, 'version'>;
  return { version: Number(row.version), values: document.values, secrets: document.secrets };
}
export type PersonAdditions = Pick<LocalValues, 'version' | 'values' | 'agent'>;
export function readPersonValues(db: SqlConnection, environmentId: string, person: string): PersonAdditions {
  const row = db
    .prepare('SELECT version,document_json FROM environment_person_values WHERE environment_id=? AND person=?')
    .get(lower(environmentId), person);
  if (!row) return { version: 0, values: '', agent: null };
  const document = storedJson(row.document_json as string) as Pick<LocalValues, 'values' | 'agent'>;
  return { version: Number(row.version), values: document.values, agent: document.agent };
}
