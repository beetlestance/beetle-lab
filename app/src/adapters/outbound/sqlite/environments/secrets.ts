import { nextVersion, requireRule } from '../../../../domain/namespaces/index.js';
import { canonicalDestination } from '../../../../domain/environments/index.js';
import type { StoredSecretRef } from '../../../../domain/environments/index.js';
import type { SealedSecret, SealedSecretRow, SecretChange, SecretSummary } from '../../../../ports/secrets.js';
import type { SqlConnection, SqlRow } from '../connection.js';
import { StorageError } from '../protocol.js';
import { lower, uuid } from '../input-values.js';
import { requirePerson, savedBy } from './change.js';
import type { ChangeContext } from './change.js';
import { personKey } from './person.js';
import { readEnvironment } from './records.js';

/** Secrets one environment may hold for one organisation, workspace or person. */
const SECRET_LIMIT = 64;
const NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
type Level = StoredSecretRef['level'];

/**
 * The key this installation encrypts with now, as its identifier; the backend says it at startup and when it makes
 * one. A secret sealed under another identifier cannot be read.
 */
let currentKey: string | null = null;
export function useSecretKey(keyId: string | null): null {
  currentKey = keyId;
  return null;
}
/** How many secrets exist at all: a new key is only ever made while there is none. */
export function countSecrets(db: SqlConnection): number {
  return Number(db.prepare('SELECT count(*) n FROM environment_secrets').get()?.n);
}
const rows = (db: SqlConnection, environmentId: string, owners: readonly (readonly [Level, string])[]): SqlRow[] =>
  owners.flatMap(([level, owner]) =>
    db
      .prepare(
        `SELECT id,name,level,destination,version,key_id,single_line,updated_at,updated_by FROM environment_secrets
         WHERE environment_id=? AND level=? AND owner=? ORDER BY name LIMIT ${SECRET_LIMIT}`,
      )
      .all(environmentId, level, owner),
  );
function owners(workspaceId: string | null, person: string | null): [Level, string][] {
  const found: [Level, string][] = [['organization', '']];
  if (workspaceId) found.push(['workspace', lower(workspaceId)]);
  if (person) found.push(['person', person]);
  return found;
}
const summary = (row: SqlRow): SecretSummary => ({
  name: row.name as string,
  level: row.level as Level,
  destination: row.destination as string,
  version: Number(row.version),
  readable: row.key_id === currentKey,
  updatedAt: row.updated_at as string,
  updatedBy: (row.updated_by as string | null) ?? null,
});
/** What resolving a run needs to know of the stored secrets: everything but their values. */
export function storedSecretRefs(
  db: SqlConnection,
  environmentId: string,
  workspaceId: string,
  person: string | null,
): StoredSecretRef[] {
  return rows(db, lower(environmentId), owners(workspaceId, person)).map((row) => {
    const { name, level, destination, version, readable } = summary(row);
    const singleLine = Number(row.single_line) === 1;
    return { id: row.id as string, name, level, destination, version, readable, singleLine };
  });
}
type Scope = { readonly organizationId: string; readonly workspaceId?: string };
/** The organisation's, the workspace's when one is named, and the caller's own. */
export function listSecrets(db: SqlConnection, scope: Scope, id: string): SecretSummary[] {
  const environment = readEnvironment(db, scope.organizationId, id);
  const person = environment.type === 'local' ? personKey() : null;
  return rows(db, environment.id, owners(scope.workspaceId ?? null, person)).map(summary);
}
/**
 * Whose secret a change is about. Only a person changes a protected environment's, and only they have their own, in a
 * local environment.
 */
function target(db: SqlConnection, id: string, change: SecretChange) {
  const environment = readEnvironment(db, change.scope.organizationId, id);
  requireRule(NAME.test(change.name));
  if (change.level === 'person') {
    requireRule(environment.type === 'local', 'conflict');
    const person = personKey();
    if (!person) throw new StorageError('environment_local_person');
    return { environment, owner: person };
  }
  requirePerson(environment);
  if (change.level === 'organization') return { environment, owner: '' };
  requireRule(change.scope.kind === 'workspace');
  return { environment, owner: lower(change.scope.workspaceId) };
}
const existing = (db: SqlConnection, environmentId: string, level: Level, owner: string, name: string) =>
  db
    .prepare('SELECT id,version FROM environment_secrets WHERE environment_id=? AND level=? AND owner=? AND name=?')
    .get(environmentId, level, owner, name);
export function setSecret(
  context: ChangeContext,
  id: string,
  change: SecretChange & { readonly sealed: SealedSecret; readonly singleLine: boolean; readonly newId: string },
): SecretSummary {
  const { db } = context;
  const { environment, owner } = target(db, id, change);
  requireRule(!environment.archived, 'conflict');
  requireRule(canonicalDestination(change.destination) === change.destination);
  const { level, name, sealed, destination } = change;
  requireRule(sealed.keyId === currentKey, 'conflict');
  const before = existing(db, environment.id, level, owner, name);
  requireRule(Number(before?.version ?? 0) === change.expectedVersion, 'conflict');
  const version = before ? nextVersion(Number(before.version)) : 1;
  const fits = change.singleLine ? 1 : 0;
  const written = [destination, sealed.keyId, sealed.nonce, sealed.data, fits, version, new Date().toISOString()];
  if (before)
    db.prepare(
      `UPDATE environment_secrets SET destination=?,key_id=?,nonce=?,sealed=?,single_line=?,version=?,updated_at=?,updated_by=?
       WHERE id=?`,
    ).run(...written, savedBy(context), before.id as string);
  else {
    const held = db
      .prepare('SELECT count(*) n FROM environment_secrets WHERE environment_id=? AND level=? AND owner=?')
      .get(environment.id, level, owner)?.n;
    requireRule(Number(held) < SECRET_LIMIT, 'capacity_unavailable');
    uuid(change.newId);
    db.prepare(
      `INSERT INTO environment_secrets(destination,key_id,nonce,sealed,single_line,version,updated_at,updated_by,
       id,environment_id,organization_id,level,owner,name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      ...written,
      savedBy(context),
      lower(change.newId),
      environment.id,
      lower(change.scope.organizationId),
      level,
      owner,
      name,
    );
  }
  return summary(rows(db, environment.id, [[level, owner]]).find((row) => row.name === name)!);
}
export function deleteSecret(context: ChangeContext, id: string, change: SecretChange): SecretSummary {
  const { db } = context;
  const { environment, owner } = target(db, id, change);
  const { level, name } = change;
  const found = rows(db, environment.id, [[level, owner]]).find((row) => row.name === name);
  requireRule(found !== undefined, 'not_found');
  requireRule(Number(found.version) === change.expectedVersion, 'conflict');
  db.prepare('DELETE FROM environment_secrets WHERE id=?').run(found.id as string);
  return summary(found);
}
/** The ciphertext of the secrets one run's offer names; one that is gone is left out. */
export function sealedSecrets(db: SqlConnection, organizationId: string, ids: readonly string[]): SealedSecretRow[] {
  requireRule(Array.isArray(ids) && ids.length <= SECRET_LIMIT);
  const find = db.prepare(
    `SELECT id,environment_id,organization_id,level,owner,name,destination,key_id,nonce,sealed
     FROM environment_secrets WHERE id=? AND organization_id=?`,
  );
  return ids.flatMap((id) => {
    const row = find.get(lower(id), lower(organizationId));
    if (!row) return [];
    return [
      {
        id: row.id as string,
        environmentId: row.environment_id as string,
        organizationId: row.organization_id as string,
        level: row.level as Level,
        owner: row.owner as string,
        name: row.name as string,
        destination: row.destination as string,
        keyId: row.key_id as string,
        nonce: row.nonce as string,
        data: row.sealed as string,
      },
    ];
  });
}
