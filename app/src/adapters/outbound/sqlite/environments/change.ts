import { encodeJson } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { Environment, WorkspaceScope } from '@beetle/contracts/api';
import { foldedName, nextVersion, requireRule } from '../../../../domain/namespaces/index.js';
import { canonicalSettings, isProtected, settingsIssues } from '../../../../domain/environments/index.js';
import type { EnvironmentSettings } from '../../../../domain/environments/index.js';
import { actingCaller, actingPerson } from '../access/attribution.js';
import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';
import { lower } from '../input-values.js';
import { ENVIRONMENT_DOCUMENT_BYTES, ENVIRONMENT_LIMIT } from './limits.js';
import { readEnvironment, settingsOf } from './records.js';

export interface ChangeContext {
  readonly db: SqlConnection;
  /** Installation administrator display name, for a change made with no named caller. */
  readonly administrator: () => string;
}
type Request = EnvironmentSettings & { readonly scope: WorkspaceScope; readonly expectedVersion?: number };

function savedBy({ db, administrator }: ChangeContext): string {
  const caller = actingCaller();
  if (!caller) return administrator();
  const query =
    caller.kind === 'user'
      ? 'SELECT coalesce(name,email) who FROM access_users WHERE id=?'
      : 'SELECT name who FROM access_service_accounts WHERE id=?';
  const who = db.prepare(query).get(caller.id)?.who;
  return (typeof who === 'string' ? who : caller.id).replace(/\p{Cc}/gu, ' ').slice(0, 128);
}
/** Only a person changes a protected environment, or turns protection on or off. */
function requirePerson(...settings: readonly EnvironmentSettings[]): void {
  if (settings.some(isProtected) && !actingPerson()) throw new StorageError('environment_person_only');
}
function checked(request: Request): { settings: EnvironmentSettings; document: string } {
  const settings = canonicalSettings(request);
  requireRule(settingsIssues(settings).length === 0);
  requireRule(Buffer.byteLength(JSON.stringify(settings)) <= ENVIRONMENT_DOCUMENT_BYTES);
  return { settings, document: encodeJson(settings, ENVIRONMENT_DOCUMENT_BYTES) };
}
function freeName(db: SqlConnection, scope: WorkspaceScope, name: string, id: string): string {
  const folded = foldedName(name);
  const taken = db
    .prepare(
      'SELECT 1 AS taken FROM environments WHERE organization_id=? AND workspace_id=? AND folded_name=? AND id<>? AND archived_at IS NULL',
    )
    .get(lower(scope.organizationId), lower(scope.workspaceId), folded, id);
  if (taken) throw new StorageError('environment_name_conflict');
  return folded;
}
function writeVersion(context: ChangeContext, scope: WorkspaceScope, id: string, version: number, document: string) {
  context.db
    .prepare(
      'INSERT INTO environment_versions(environment_id,version,organization_id,workspace_id,document_json,saved_at,saved_by) VALUES(?,?,?,?,?,?,?)',
    )
    .run(
      id,
      version,
      lower(scope.organizationId),
      lower(scope.workspaceId),
      document,
      new Date().toISOString(),
      savedBy(context),
    );
}
export function createEnvironment(context: ChangeContext, id: string, request: Request): Environment {
  const { db } = context;
  const scope = request.scope;
  const { settings, document } = checked(request);
  requirePerson(settings);
  const count = db
    .prepare('SELECT count(*) n FROM environments WHERE organization_id=? AND workspace_id=? AND archived_at IS NULL')
    .get(lower(scope.organizationId), lower(scope.workspaceId))?.n;
  if (Number(count) >= ENVIRONMENT_LIMIT) throw new StorageError('environment_limit');
  const key = lower(id);
  db.prepare(
    'INSERT INTO environments(id,organization_id,workspace_id,folded_name,version,archived_at) VALUES(?,?,?,?,1,NULL)',
  ).run(key, lower(scope.organizationId), lower(scope.workspaceId), freeName(db, scope, settings.name, key));
  writeVersion(context, scope, key, 1, document);
  return readEnvironment(db, scope, key);
}
function current(db: SqlConnection, id: string, request: { scope: WorkspaceScope; expectedVersion?: number }) {
  const found = readEnvironment(db, request.scope, id);
  requireRule(found.version === request.expectedVersion && !found.archived, 'conflict');
  return found;
}
export function updateEnvironment(context: ChangeContext, id: string, request: Request): Environment {
  const { db } = context;
  const previous = current(db, id, request);
  const { settings, document } = checked(request);
  requirePerson(settingsOf(previous), settings);
  const version = nextVersion(previous.version);
  const folded = freeName(db, request.scope, settings.name, previous.id);
  db.prepare('UPDATE environments SET version=?,folded_name=? WHERE id=?').run(version, folded, previous.id);
  writeVersion(context, request.scope, previous.id, version, document);
  return readEnvironment(db, request.scope, previous.id);
}
/** Archived, not deleted: finished runs and old suite revisions keep naming it. */
export function archiveEnvironment(
  context: ChangeContext,
  id: string,
  request: { scope: WorkspaceScope; expectedVersion: number },
): Environment {
  requireRule(validateApi('WorkspaceScope', request.scope).ok);
  const previous = current(context.db, id, request);
  requirePerson(settingsOf(previous));
  context.db.prepare('UPDATE environments SET archived_at=? WHERE id=?').run(new Date().toISOString(), previous.id);
  return readEnvironment(context.db, request.scope, previous.id);
}
