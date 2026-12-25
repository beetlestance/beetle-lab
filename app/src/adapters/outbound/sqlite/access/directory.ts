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

function userRow(db: SqlConnection, id: string): UserRow | undefined {
  const row = db.prepare(`${USER} WHERE u.id=?`).get(id);
  return row && toUser(row);
}
function toUser(row: Record<string, unknown>): UserRow {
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
  };
}
export function listUsers(db: SqlConnection): { items: UserRow[]; truncated: boolean } {
  const rows = db.prepare(`${USER} ORDER BY u.created_at,u.id LIMIT ${LIST_LIMIT + 1}`).all();
  return { items: rows.slice(0, LIST_LIMIT).map(toUser), truncated: rows.length > LIST_LIMIT };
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
