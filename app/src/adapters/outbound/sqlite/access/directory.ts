import type { SqlConnection } from '../connection.js';
import type { Actor, Refused, UserRow } from '../../../../ports/access.js';
import { audit, LIST_LIMIT, num, requireAdmin, str, strOrNull } from './common.js';

const refuse = (refused: Refused['refused']): Refused => ({ refused });
const done = { done: true } as const;

/** Roles in what is retired reach nothing, so they do not count as access. */
const USER = `SELECT u.id,u.issuer,u.email,u.name,u.role,u.disabled,u.created_at,u.last_sign_in_at,
 (SELECT COUNT(*) FROM access_grants g JOIN workspaces w ON w.id=g.workspace_id AND w.retired=0
  WHERE g.principal_kind='user' AND g.principal_id=u.id) AS grants,
 (SELECT COUNT(*) FROM organizations o WHERE o.retired=0 AND (
  EXISTS(SELECT 1 FROM access_organization_grants g
   WHERE g.organization_id=o.id AND g.principal_kind='user' AND g.principal_id=u.id)
  OR EXISTS(SELECT 1 FROM access_grants g JOIN workspaces w ON w.id=g.workspace_id AND w.retired=0
   WHERE w.organization_id=o.id AND g.principal_kind='user' AND g.principal_id=u.id))) AS organizations
 FROM access_users u`;

type Named = UserRow['organizations'];
/** The first few organisations a person has a role in, by name; the count says how many there are. */
const NAMED = `WITH reach AS (
  SELECT principal_id AS user_id,organization_id,role FROM access_organization_grants WHERE principal_kind='user'
  UNION ALL
  SELECT g.principal_id,w.organization_id,NULL FROM access_grants g
  JOIN workspaces w ON w.id=g.workspace_id AND w.retired=0 WHERE g.principal_kind='user'),
 held AS (
  SELECT r.user_id AS user_id,o.id AS id,o.name AS name,MAX(r.role) AS role,
   ROW_NUMBER() OVER (PARTITION BY r.user_id ORDER BY o.name,o.id) AS position
  FROM reach r JOIN organizations o ON o.id=r.organization_id AND o.retired=0 GROUP BY r.user_id,o.id,o.name)
 SELECT user_id,id,name,role FROM held WHERE position<=3`;
function namedOrganizations(db: SqlConnection, userId?: string): Map<string, Named> {
  const query = db.prepare(`${NAMED}${userId === undefined ? '' : ' AND user_id=?'} ORDER BY user_id,position`);
  const named = new Map<string, Named[number][]>();
  for (const row of userId === undefined ? query.all() : query.all(userId)) {
    const entry = { id: str(row, 'id'), name: str(row, 'name'), role: strOrNull(row, 'role') as Named[number]['role'] };
    const user = str(row, 'user_id');
    named.set(user, [...(named.get(user) ?? []), entry]);
  }
  return named;
}

function userRow(db: SqlConnection, id: string): UserRow | undefined {
  const row = db.prepare(`${USER} WHERE u.id=?`).get(id);
  return row && toUser(row, namedOrganizations(db, id));
}
function toUser(row: Record<string, unknown>, named: ReadonlyMap<string, Named>): UserRow {
  const r = row as Parameters<typeof str>[0];
  return {
    id: str(r, 'id'),
    issuer: str(r, 'issuer'),
    email: strOrNull(r, 'email'),
    name: strOrNull(r, 'name'),
    installationRole: str(r, 'role') as UserRow['installationRole'],
    disabled: num(r, 'disabled') !== 0,
    createdAt: str(r, 'created_at'),
    lastSignInAt: strOrNull(r, 'last_sign_in_at'),
    grantCount: num(r, 'grants'),
    organizationCount: num(r, 'organizations'),
    organizations: named.get(str(r, 'id')) ?? [],
  };
}
export function listUsers(db: SqlConnection): { items: UserRow[]; truncated: boolean } {
  const rows = db.prepare(`${USER} ORDER BY u.created_at,u.id LIMIT ${LIST_LIMIT + 1}`).all();
  const named = namedOrganizations(db);
  return { items: rows.slice(0, LIST_LIMIT).map((row) => toUser(row, named)), truncated: rows.length > LIST_LIMIT };
}

function endAccess(db: SqlConnection, userId: string, now: string): void {
  db.prepare('DELETE FROM access_sessions WHERE user_id=?').run(userId);
  db.prepare('UPDATE access_tokens SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').run(now, userId);
}

/** Owner and Admin set another user's installation role or disable it; the owner row only moves by transfer. */
export function patchUser(
  db: SqlConnection,
  actor: Actor,
  userId: string,
  change: { role?: 'admin' | 'none'; disabled?: boolean },
  now: string,
): UserRow | Refused {
  if (!requireAdmin(db, actor)) return refuse('forbidden');
  const target = userRow(db, userId);
  if (!target) return refuse('not_found');
  if (target.installationRole === 'owner' || target.issuer === 'beetle:local') return refuse('forbidden');
  applyRole(db, actor, target, change.role, now);
  applyDisabled(db, actor, target, change.disabled, now);
  return userRow(db, userId)!;
}
function applyRole(
  db: SqlConnection,
  actor: Actor,
  target: UserRow,
  role: 'admin' | 'none' | undefined,
  now: string,
): void {
  if (role === undefined || role === target.installationRole) return;
  db.prepare('UPDATE access_users SET role=? WHERE id=?').run(role, target.id);
  audit(
    db,
    actor,
    {
      action: 'user.role',
      targetKind: 'user',
      targetId: target.id,
      workspaceId: null,
      detail: `${target.installationRole} to ${role}`,
    },
    now,
  );
}
function applyDisabled(
  db: SqlConnection,
  actor: Actor,
  target: UserRow,
  disabled: boolean | undefined,
  now: string,
): void {
  if (disabled === undefined || disabled === target.disabled) return;
  db.prepare('UPDATE access_users SET disabled=? WHERE id=?').run(disabled ? 1 : 0, target.id);
  if (disabled) endAccess(db, target.id, now);
  audit(
    db,
    actor,
    {
      action: disabled ? 'user.disable' : 'user.enable',
      targetKind: 'user',
      targetId: target.id,
      workspaceId: null,
      detail: null,
    },
    now,
  );
}

/** Only the owner hands ownership to an active user; the previous owner becomes an Admin. */
export function transferOwnership(db: SqlConnection, actor: Actor, userId: string, now: string): typeof done | Refused {
  if (!requireAdmin(db, actor, true)) return refuse('forbidden');
  const target = userRow(db, userId);
  if (!target) return refuse('not_found');
  if (target.disabled || target.issuer === 'beetle:local' || target.installationRole === 'owner')
    return refuse('conflict');
  db.prepare("UPDATE access_users SET role='admin' WHERE id=?").run(actor.id);
  db.prepare("UPDATE access_users SET role='owner' WHERE id=?").run(userId);
  audit(
    db,
    actor,
    { action: 'owner.transfer', targetKind: 'user', targetId: userId, workspaceId: null, detail: null },
    now,
  );
  return done;
}

/** Whether someone signed in as the Owner; the loopback browser's own row does not count. */
export function ownerClaimed(db: SqlConnection): { ownerClaimed: boolean } {
  const owner = db.prepare("SELECT 1 AS x FROM access_users WHERE role='owner' AND issuer<>'beetle:local'").get();
  return { ownerClaimed: owner !== undefined };
}
