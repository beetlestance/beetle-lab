import { encodeJson } from '@beetle/contracts';
import type { LocalValues, RunOnRequest, WorkspaceEnvironment, WorkspaceScope } from '@beetle/contracts/api';
import { nextVersion, requireRule } from '../../../../domain/namespaces/index.js';
import { canonicalReferences, valueIssues } from '../../../../domain/environments/index.js';
import type { SecretReference } from '../../../../domain/environments/index.js';
import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';
import { lower } from '../input-values.js';
import { requirePerson } from './change.js';
import { ENVIRONMENT_DOCUMENT_BYTES } from './limits.js';
import { personKey } from './person.js';
import { listEnvironments, readEnvironment, readPersonValues, readWorkspaceValues } from './records.js';

type OrganizationScope = LocalValues['scope'];

export function workspaceEnvironments(db: SqlConnection, scope: WorkspaceScope): WorkspaceEnvironment[] {
  return listEnvironments(db, scope.organizationId).map((environment) => {
    const { values, secrets, version } = readWorkspaceValues(db, environment.id, scope.workspaceId);
    return { environment, values, secrets, valuesVersion: version };
  });
}
export function putWorkspaceValues(
  db: SqlConnection,
  id: string,
  request: { scope: WorkspaceScope; expectedVersion: number; values: string; secrets: readonly SecretReference[] },
): WorkspaceEnvironment {
  const { scope } = request;
  const environment = readEnvironment(db, scope.organizationId, id);
  requireRule(!environment.archived, 'conflict');
  requirePerson(environment);
  const before = readWorkspaceValues(db, environment.id, scope.workspaceId);
  requireRule(before.version === request.expectedVersion, 'conflict');
  const secrets = canonicalReferences(request.secrets);
  requireRule(valueIssues(request.values, secrets).length === 0);
  const document = encodeJson({ values: request.values, secrets }, ENVIRONMENT_DOCUMENT_BYTES);
  const version = before.version ? nextVersion(before.version) : 1;
  db.prepare(
    `INSERT INTO environment_workspace_values(environment_id,organization_id,workspace_id,version,document_json)
    VALUES(?,?,?,?,?) ON CONFLICT(environment_id,workspace_id) DO UPDATE SET version=excluded.version,
    document_json=excluded.document_json`,
  ).run(environment.id, lower(scope.organizationId), lower(scope.workspaceId), version, document);
  return { environment, values: request.values, secrets, valuesVersion: version };
}
function localEnvironment(db: SqlConnection, scope: OrganizationScope, id: string) {
  const environment = readEnvironment(db, scope.organizationId, id);
  requireRule(environment.type === 'local' && !environment.archived, 'conflict');
  const person = personKey();
  if (!person) throw new StorageError('environment_local_person');
  return { environment, person };
}
export function getLocalValues(db: SqlConnection, scope: OrganizationScope, id: string): LocalValues {
  const { environment, person } = localEnvironment(db, scope, id);
  return { scope, environmentId: environment.id, ...readPersonValues(db, environment.id, person) };
}
export function putLocalValues(
  db: SqlConnection,
  id: string,
  request: { scope: OrganizationScope; expectedVersion: number; values: string; agent: RunOnRequest | null },
): LocalValues {
  const { environment, person } = localEnvironment(db, request.scope, id);
  const before = readPersonValues(db, environment.id, person);
  requireRule(before.version === request.expectedVersion, 'conflict');
  requireRule(valueIssues(request.values).length === 0);
  const document = encodeJson({ values: request.values, agent: request.agent }, ENVIRONMENT_DOCUMENT_BYTES);
  const version = before.version ? nextVersion(before.version) : 1;
  db.prepare(
    `INSERT INTO environment_person_values(environment_id,organization_id,person,version,document_json)
    VALUES(?,?,?,?,?) ON CONFLICT(environment_id,person) DO UPDATE SET version=excluded.version,
    document_json=excluded.document_json`,
  ).run(environment.id, lower(request.scope.organizationId), person, version, document);
  const { values, agent } = request;
  return { scope: request.scope, environmentId: environment.id, version, values, agent };
}
