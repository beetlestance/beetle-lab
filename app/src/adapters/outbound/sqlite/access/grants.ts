/** Decisions 077 and 100: a role on one workspace, and everyone whose role reaches it. */
import type { Actor, Refused, WorkspaceAccessRow } from '../../../../ports/access.js';
import type { OrganizationRole, PrincipalKind, WorkspaceRole } from '../../../../domain/access/index.js';
import type { SqlConnection, SqlRow } from '../connection.js';
import { audit, authorityIn, num, organizationRoleOf, str, strOrNull } from './common.js';
import type { Authority } from './common.js';

const refuse = (refused: Refused['refused']): Refused => ({ refused });
const done = { done: true } as const;
const LIST = 1000;

export interface Who {
  readonly kind: PrincipalKind;
  readonly principalId: string;
}
export const whoKey = (row: SqlRow): string => `${str(row, 'principal_kind')}/${str(row, 'principal_id')}`;

/** Joined to a table of roles `g`: who the row is about. The Owner and an installation Admin are never listed. */
export const PERSON = `CASE WHEN g.principal_kind='user' THEN u.name ELSE a.name END AS name,
 CASE WHEN g.principal_kind='user' THEN u.email ELSE a.description END AS detail,
 CASE WHEN g.principal_kind='user' THEN u.disabled ELSE a.disabled END AS disabled,
 CASE WHEN g.principal_kind='user' THEN u.last_sign_in_at ELSE a.last_seen_at END AS seen_at`;
export const PEOPLE = `LEFT JOIN access_users u ON g.principal_kind='user' AND u.id=g.principal_id AND u.role='none'
 LEFT JOIN access_service_accounts a ON g.principal_kind='service_account' AND a.id=g.principal_id`;
export const KNOWN = '(u.id IS NOT NULL OR a.id IS NOT NULL)';
export const person = (row: SqlRow) => ({
  principalKind: str(row, 'principal_kind') as PrincipalKind,
  principalId: str(row, 'principal_id'),
  name: strOrNull(row, 'name'),
  // An account's description may be empty or longer than the entry allows.
  detail: strOrNull(row, 'detail')?.slice(0, 254) || null,
  disabled: num(row, 'disabled') !== 0,
});

/** Everyone with a role on the workspace itself or on its organisation, both named. */
export function listWorkspaceAccess(db: SqlConnection, workspaceId: string): WorkspaceAccessRow[] {
  const own = db
    .prepare(
      `SELECT g.principal_kind,g.principal_id,g.role,g.granted_at,${PERSON} FROM access_grants g ${PEOPLE}
       WHERE g.workspace_id=? AND ${KNOWN} ORDER BY g.granted_at,g.principal_id LIMIT ${LIST}`,
    )
    .all(workspaceId);
  const whole = db
    .prepare(
      `SELECT g.principal_kind,g.principal_id,g.role,g.granted_at,${PERSON} FROM access_organization_grants g ${PEOPLE}
       WHERE g.organization_id=(SELECT w.organization_id FROM workspaces w WHERE w.id=?) AND ${KNOWN}
       ORDER BY g.granted_at,g.principal_id LIMIT ${LIST}`,
    )
    .all(workspaceId);
  const roles = new Map(whole.map((row) => [whoKey(row), str(row, 'role') as OrganizationRole]));
  const listed = new Set(own.map(whoKey));
  return [
    ...own.map((row) => ({
      ...person(row),
      role: str(row, 'role') as WorkspaceRole,
      organizationRole: roles.get(whoKey(row)) ?? null,
      grantedAt: str(row, 'granted_at'),
    })),
    ...whole
      .filter((row) => !listed.has(whoKey(row)))
      .map((row) => ({
        ...person(row),
        role: null,
        organizationRole: str(row, 'role') as OrganizationRole,
        grantedAt: str(row, 'granted_at'),
      })),
  ].slice(0, LIST);
}

/** Whether they already have a role on the organisation or on one of its workspaces. */
export function belongsTo(db: SqlConnection, who: Who, organizationId: string): boolean {
  if (organizationRoleOf(db, who.kind, who.principalId, organizationId) !== null) return true;
  const row = db
    .prepare(
      `SELECT 1 AS found FROM access_grants g JOIN workspaces w ON w.id=g.workspace_id AND w.retired=0
       WHERE g.principal_kind=? AND g.principal_id=? AND w.organization_id=? LIMIT 1`,
    )
    .get(who.kind, who.principalId, organizationId);
  return row !== undefined;
}

/**
 * Whether the actor's word counts for this person or account. An organisation's Admin changes only who is already
 * in it, and never another Admin; anyone else is answered as unknown, so nothing about them is learnt.
 */
export function targetRefusal(
  db: SqlConnection,
  authority: Authority,
  who: Who,
  organizationId: string,
): Refused['refused'] | null {
  const row =
    who.kind === 'user'
      ? db.prepare('SELECT role FROM access_users WHERE id=?').get(who.principalId)
      : db.prepare("SELECT 'none' AS role FROM access_service_accounts WHERE id=?").get(who.principalId);
  if (!row) return 'not_found';
  if (authority === 'installation') return row.role === 'none' ? null : 'invalid';
  if (row.role !== 'none' || !belongsTo(db, who, organizationId)) return 'not_found';
  return organizationRoleOf(db, who.kind, who.principalId, organizationId) === 'admin' ? 'forbidden' : null;
}

export interface At {
  readonly actor: Actor;
  readonly now: string;
}
/** Replaces the role on one workspace and audits it; the caller checked who may. */
export function writeGrant(db: SqlConnection, { actor, now }: At, who: Who, workspaceId: string, role: WorkspaceRole) {
  removeGrant(db, who, workspaceId);
  db.prepare(
    'INSERT INTO access_grants(principal_kind,principal_id,workspace_id,role,granted_at) VALUES(?,?,?,?,?)',
  ).run(who.kind, who.principalId, workspaceId, role, now);
  const target = { targetKind: who.kind, targetId: who.principalId, workspaceId };
  audit(db, actor, { action: 'grant.put', ...target, detail: role }, now);
}
function removeGrant(db: SqlConnection, who: Who, workspaceId: string): boolean {
  const removed = db
    .prepare('DELETE FROM access_grants WHERE principal_kind=? AND principal_id=? AND workspace_id=?')
    .run(who.kind, who.principalId, workspaceId);
  return Number(removed.changes) > 0;
}
/** False when there was none to remove; nothing is audited then. */
export function dropGrant(db: SqlConnection, { actor, now }: At, who: Who, workspaceId: string): boolean {
  if (!removeGrant(db, who, workspaceId)) return false;
  const target = { targetKind: who.kind, targetId: who.principalId, workspaceId };
  audit(db, actor, { action: 'grant.delete', ...target, detail: null }, now);
  return true;
}

/** Why the actor may not change this role on this workspace, or null. */
function refusal(db: SqlConnection, actor: Actor, who: Who, workspaceId: string): Refused['refused'] | null {
  const row = db.prepare('SELECT organization_id FROM workspaces WHERE id=? AND retired=0').get(workspaceId);
  if (!row) return 'not_found';
  const organizationId = str(row, 'organization_id');
  const authority = authorityIn(db, actor, organizationId);
  return authority === null ? 'forbidden' : targetRefusal(db, authority, who, organizationId);
}
export function putGrant(
  db: SqlConnection,
  actor: Actor,
  grant: Who & { workspaceId: string; role: WorkspaceRole },
  now: string,
): WorkspaceAccessRow | Refused {
  const refused = refusal(db, actor, grant, grant.workspaceId);
  if (refused) return refuse(refused);
  writeGrant(db, { actor, now }, grant, grant.workspaceId, grant.role);
  return listWorkspaceAccess(db, grant.workspaceId).find(
    (entry) => entry.principalKind === grant.kind && entry.principalId === grant.principalId,
  )!;
}
export function deleteGrant(
  db: SqlConnection,
  actor: Actor,
  grant: Who & { workspaceId: string },
  now: string,
): typeof done | Refused {
  const refused = refusal(db, actor, grant, grant.workspaceId);
  if (refused) return refuse(refused);
  return dropGrant(db, { actor, now }, grant, grant.workspaceId) ? done : refuse('not_found');
}
