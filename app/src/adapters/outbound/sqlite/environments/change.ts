import { encodeJson } from '@beetle/contracts';
import type { Environment } from '@beetle/contracts/api';
import { foldedName, nextVersion, requireRule } from '../../../../domain/namespaces/index.js';
import { canonicalSettings, clip, isProtected, valueIssues } from '../../../../domain/environments/index.js';
import type { EnvironmentSettings } from '../../../../domain/environments/index.js';
import { actingActor, actingCaller, actingPerson } from '../access/attribution.js';
import { forgetEnvironment } from '../access/environments.js';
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
type Scope = { readonly organizationId: string };
type CreateRequest = EnvironmentSettings & { readonly scope: Scope };
type UpdateRequest = Omit<EnvironmentSettings, 'type'> & { readonly scope: Scope; readonly expectedVersion: number };

export function savedBy({ db, administrator }: ChangeContext): string {
  const caller = actingCaller();
  if (!caller) return administrator();
  const query =
    caller.kind === 'user'
      ? 'SELECT coalesce(name,email) who FROM access_users WHERE id=?'
      : 'SELECT name who FROM access_service_accounts WHERE id=?';
  const who = db.prepare(query).get(caller.id)?.who;
  return clip((typeof who === 'string' ? who : caller.id).replace(/\p{Cc}/gu, ' '), 128);
}
/** Only a person changes a protected environment, or turns protection on or off. */
export function requirePerson(...settings: readonly { type: EnvironmentSettings['type']; confirm: boolean }[]): void {
  if (settings.some(isProtected) && !actingPerson()) throw new StorageError('environment_person_only');
}
function checked(input: EnvironmentSettings): { settings: EnvironmentSettings; document: string } {
  const settings = canonicalSettings(input);
  requireRule(valueIssues(settings.values, settings.secrets).length === 0);
  requireRule(Buffer.byteLength(JSON.stringify(settings)) <= ENVIRONMENT_DOCUMENT_BYTES);
  return { settings, document: encodeJson(settings, ENVIRONMENT_DOCUMENT_BYTES) };
}
function freeName(db: SqlConnection, organizationId: string, name: string, id: string): string {
  const folded = foldedName(name);
  const taken = db
    .prepare(
      'SELECT 1 AS taken FROM environments WHERE organization_id=? AND folded_name=? AND id<>? AND archived_at IS NULL',
    )
    .get(organizationId, folded, id);
  if (taken) throw new StorageError('environment_name_conflict');
  return folded;
}
function writeVersion(context: ChangeContext, organizationId: string, id: string, version: number, document: string) {
  context.db
    .prepare(
      'INSERT INTO environment_versions(environment_id,version,organization_id,document_json,saved_at,saved_by) VALUES(?,?,?,?,?,?)',
    )
    .run(id, version, organizationId, document, new Date().toISOString(), savedBy(context));
}
export function createEnvironment(context: ChangeContext, id: string, request: CreateRequest): Environment {
  const { db } = context;
  const organization = lower(request.scope.organizationId);
  const { settings, document } = checked(request);
  requirePerson(settings);
  const count = db
    .prepare('SELECT count(*) n FROM environments WHERE organization_id=? AND archived_at IS NULL')
    .get(organization)?.n;
  if (Number(count) >= ENVIRONMENT_LIMIT) throw new StorageError('environment_limit');
  const key = lower(id);
  db.prepare(
    'INSERT INTO environments(id,organization_id,type,folded_name,version,archived_at) VALUES(?,?,?,?,1,NULL)',
  ).run(key, organization, settings.type, freeName(db, organization, settings.name, key));
  writeVersion(context, organization, key, 1, document);
  return readEnvironment(db, organization, key);
}
export function current(db: SqlConnection, id: string, request: { scope: Scope; expectedVersion: number }) {
  const found = readEnvironment(db, request.scope.organizationId, id);
  requireRule(found.version === request.expectedVersion && !found.archived, 'conflict');
  return found;
}
export function updateEnvironment(context: ChangeContext, id: string, request: UpdateRequest): Environment {
  const { db } = context;
  const previous = current(db, id, request);
  const organization = lower(request.scope.organizationId);
  // The type is fixed when the environment is created.
  const { settings, document } = checked({ ...request, type: previous.type });
  requirePerson(settingsOf(previous), settings);
  const version = nextVersion(previous.version);
  const folded = freeName(db, organization, settings.name, previous.id);
  db.prepare('UPDATE environments SET version=?,folded_name=? WHERE id=?').run(version, folded, previous.id);
  writeVersion(context, organization, previous.id, version, document);
  if (!isProtected(settings)) forgetEnvironment(db, actingActor(db), previous.id, 'no longer protected');
  return readEnvironment(db, organization, previous.id);
}
/** Archived, not deleted: finished runs and old suite revisions keep naming it. */
export function archiveEnvironment(
  context: ChangeContext,
  id: string,
  request: { scope: Scope; expectedVersion: number },
): Environment {
  const previous = current(context.db, id, request);
  requirePerson(settingsOf(previous));
  context.db.prepare('UPDATE environments SET archived_at=? WHERE id=?').run(new Date().toISOString(), previous.id);
  forgetEnvironment(context.db, actingActor(context.db), previous.id, 'archived');
  return readEnvironment(context.db, request.scope.organizationId, previous.id);
}
