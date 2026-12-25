import type { SqlConnection, SqlRow } from '../connection.js';
import type { Actor } from '../../../../ports/access.js';
import { higher } from '../../../../domain/access/index.js';
import type {
  GrantRecord,
  OrganizationGrant,
  OrganizationRole,
  PrincipalKind,
  PrincipalRecord,
} from '../../../../domain/access/index.js';

/** The most workspaces one person's roles reach; past it the rest stay hidden rather than the request failing. */
export const GRANT_LIMIT = 5000;
export const LIST_LIMIT = 500;
export const str = (row: SqlRow, key: string): string => row[key] as string;
export const strOrNull = (row: SqlRow, key: string): string | null => (row[key] as string | null) ?? null;
export const num = (row: SqlRow, key: string): number => Number(row[key]);

/** One audit row; every change in this module writes it in the same transaction. */
export function audit(
  db: SqlConnection,
  actor: Actor,
  entry: {
    action: string;
    targetKind: string | null;
    targetId: string | null;
    workspaceId: string | null;
    detail: string | null;
  },
  now: string,
): void {
  db.prepare(
    'INSERT INTO access_audit(at,actor_kind,actor_id,actor_name,via,action,target_kind,target_id,workspace_id,detail,token_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    now,
    actor.kind,
    actor.id,
    actor.name?.slice(0, 256) ?? null,
    actor.via,
    entry.action,
    entry.targetKind,
    entry.targetId,
    entry.workspaceId,
    entry.detail?.slice(0, 512) ?? null,
    actor.tokenId ?? null,
  );
}
export const SYSTEM: Actor = { kind: 'system', id: null, name: null, via: 'session' };

/**
 * The form an address is compared in, the same in both databases: only A to Z are folded, because a wider folding differs
 * between them and makes some different letters equal.
 */
export function emailKey(email: string): string {
  return email.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/** The acting user's name for the audit rows of a change it made. */
export function label(row: SqlRow | undefined): string | null {
  return row ? (strOrNull(row, 'name') ?? strOrNull(row, 'email')) : null;
}

/** Defence in depth: the store itself refuses an admin command from anything but an active Owner or Admin. */
export function requireAdmin(db: SqlConnection, actor: Actor, ownerOnly = false): boolean {
  if (actor.kind !== 'user' || actor.id === null) return false;
  const row = db.prepare('SELECT role,disabled FROM access_users WHERE id=?').get(actor.id);
  if (!row || num(row, 'disabled') !== 0) return false;
  return ownerOnly ? row.role === 'owner' : row.role === 'owner' || row.role === 'admin';
}

/** Whose word a change of an organisation's members is: the installation's administrator or the organisation's own. */
export type Authority = 'installation' | 'organization';
/** Decision 100: the organisation-scoped counterpart of `requireAdmin`; null when the actor may change nothing there. */
export function authorityIn(db: SqlConnection, actor: Actor, organizationId: string): Authority | null {
  if (requireAdmin(db, actor)) return 'installation';
  if (actor.kind !== 'user' || actor.id === null) return null;
  const row = db.prepare('SELECT disabled FROM access_users WHERE id=?').get(actor.id);
  if (!row || num(row, 'disabled') !== 0) return null;
  return organizationRoleOf(db, 'user', actor.id, organizationId) === 'admin' ? 'organization' : null;
}
/** The role held on the organisation itself, or null. */
export function organizationRoleOf(
  db: SqlConnection,
  kind: PrincipalKind,
  id: string,
  organizationId: string,
): OrganizationRole | null {
  const row = db
    .prepare(
      `SELECT g.role FROM access_organization_grants g JOIN organizations o ON o.id=g.organization_id AND o.retired=0
       WHERE g.principal_kind=? AND g.principal_id=? AND g.organization_id=?`,
    )
    .get(kind, id, organizationId.toLowerCase());
  return row ? (str(row, 'role') as OrganizationRole) : null;
}
/** The role in effect in one workspace: the higher of the organisation's and the workspace's own. */
export function workspaceRoleOf(
  db: SqlConnection,
  kind: PrincipalKind,
  id: string,
  workspaceId: string,
): OrganizationRole | undefined {
  return reachedWorkspaces(db, kind, id).find((grant) => grant.workspaceId === workspaceId.toLowerCase())?.role;
}

const ORGANIZATIONS = `SELECT g.organization_id,g.role FROM access_organization_grants g
 JOIN organizations o ON o.id=g.organization_id AND o.retired=0
 WHERE g.principal_kind=? AND g.principal_id=? ORDER BY g.organization_id LIMIT ${GRANT_LIMIT}`;
const OWN_GRANTS = `SELECT w.id AS workspace_id,w.organization_id,g.role FROM access_grants g
 JOIN workspaces w ON w.id=g.workspace_id AND w.retired=0
 WHERE g.principal_kind=? AND g.principal_id=? ORDER BY w.id LIMIT ${GRANT_LIMIT}`;
const ORGANIZATION_WORKSPACES = `SELECT w.id AS workspace_id,w.organization_id,g.role FROM access_organization_grants g
 JOIN workspaces w ON w.organization_id=g.organization_id AND w.retired=0
 WHERE g.principal_kind=? AND g.principal_id=? ORDER BY w.id LIMIT ${GRANT_LIMIT}`;

/** Every workspace the principal has a role in, with the role in effect there. */
function reachedWorkspaces(db: SqlConnection, kind: PrincipalKind, id: string): GrantRecord[] {
  const reached = new Map<string, GrantRecord>();
  for (const sql of [OWN_GRANTS, ORGANIZATION_WORKSPACES])
    for (const row of db.prepare(sql).all(kind, id)) {
      const workspaceId = str(row, 'workspace_id');
      const role = str(row, 'role') as OrganizationRole;
      const known = reached.get(workspaceId);
      const organizationId = str(row, 'organization_id');
      reached.set(workspaceId, { workspaceId, organizationId, role: known ? higher(known.role, role) : role });
    }
  return [...reached.values()].slice(0, GRANT_LIMIT);
}
const organizationsOf = (db: SqlConnection, kind: PrincipalKind, id: string): OrganizationGrant[] =>
  db
    .prepare(ORGANIZATIONS)
    .all(kind, id)
    .map((row) => ({ organizationId: str(row, 'organization_id'), role: str(row, 'role') as OrganizationRole }));

/** The principal as it stands now, or null when it is unknown or disabled. */
export function loadPrincipal(db: SqlConnection, kind: PrincipalKind, id: string): PrincipalRecord | null {
  const person =
    kind === 'user'
      ? db.prepare('SELECT id,email,name,role,disabled FROM access_users WHERE id=?').get(id)
      : db
          .prepare("SELECT id,NULL AS email,name,'none' AS role,disabled FROM access_service_accounts WHERE id=?")
          .get(id);
  if (!person || num(person, 'disabled') !== 0) return null;
  const installationRole = str(person, 'role') as PrincipalRecord['installationRole'];
  const everywhere = installationRole !== 'none';
  return {
    kind,
    id,
    name: strOrNull(person, 'name'),
    email: strOrNull(person, 'email'),
    installationRole,
    organizations: everywhere ? [] : organizationsOf(db, kind, id),
    grants: everywhere ? [] : reachedWorkspaces(db, kind, id),
  };
}
