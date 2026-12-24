import type { SqlConnection } from '../connection.js';
import type { Actor, Refused, UserRow, WorkspaceAccessRow } from '../../../../ports/access.js';
import type { DefaultRole, PrincipalKind, WorkspaceRole } from '../../../../domain/access/index.js';
import { audit, LIST_LIMIT, num, requireAdmin, str, strOrNull } from './common.js';

const refuse = (refused: Refused['refused']): Refused => ({ refused });
const done = { done: true } as const;

function userRow(db: SqlConnection, id: string): UserRow | undefined {
  const row = db
    .prepare(
      `SELECT u.id,u.issuer,u.email,u.name,u.role,u.disabled,u.created_at,u.last_sign_in_at,
       (SELECT COUNT(*) FROM access_grants g WHERE g.principal_kind='user' AND g.principal_id=u.id) AS grants
       FROM access_users u WHERE u.id=?`,
    )
    .get(id);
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
  };
}
export function listUsers(db: SqlConnection): { items: UserRow[]; truncated: boolean } {
  const rows = db
    .prepare(
      `SELECT u.id,u.issuer,u.email,u.name,u.role,u.disabled,u.created_at,u.last_sign_in_at,
       (SELECT COUNT(*) FROM access_grants g WHERE g.principal_kind='user' AND g.principal_id=u.id) AS grants
       FROM access_users u ORDER BY u.created_at,u.id LIMIT ${LIST_LIMIT + 1}`,
    )
    .all();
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

export function getSettings(db: SqlConnection): { defaultRole: DefaultRole; ownerClaimed: boolean } {
  const row = db.prepare('SELECT default_role FROM access_settings WHERE id=1').get();
  const owner = db.prepare("SELECT 1 AS x FROM access_users WHERE role='owner' AND issuer<>'beetle:local'").get();
  return { defaultRole: row?.default_role === 'viewer' ? 'viewer' : 'none', ownerClaimed: owner !== undefined };
}
export function patchSettings(
  db: SqlConnection,
  actor: Actor,
  defaultRole: DefaultRole,
  now: string,
): { defaultRole: DefaultRole } | Refused {
  if (!requireAdmin(db, actor)) return refuse('forbidden');
  db.prepare('UPDATE access_settings SET default_role=? WHERE id=1').run(defaultRole);
  audit(
    db,
    actor,
    {
      action: 'settings.default_role',
      targetKind: 'installation',
      targetId: null,
      workspaceId: null,
      detail: defaultRole,
    },
    now,
  );
  return { defaultRole };
}

function accessEntry(
  db: SqlConnection,
  kind: PrincipalKind,
  id: string,
  workspaceId: string,
): WorkspaceAccessRow | undefined {
  return listWorkspaceAccess(db, workspaceId).find((entry) => entry.principalKind === kind && entry.principalId === id);
}
export function listWorkspaceAccess(db: SqlConnection, workspaceId: string): WorkspaceAccessRow[] {
  const rows = db
    .prepare(
      `SELECT g.principal_kind,g.principal_id,g.role,g.granted_at,
       CASE WHEN g.principal_kind='user' THEN u.name ELSE a.name END AS name,
       CASE WHEN g.principal_kind='user' THEN u.email ELSE a.description END AS detail,
       CASE WHEN g.principal_kind='user' THEN u.disabled ELSE a.disabled END AS disabled
       FROM access_grants g
       LEFT JOIN access_users u ON g.principal_kind='user' AND u.id=g.principal_id
       LEFT JOIN access_service_accounts a ON g.principal_kind='service_account' AND a.id=g.principal_id
       WHERE g.workspace_id=? ORDER BY g.granted_at,g.principal_id LIMIT 1000`,
    )
    .all(workspaceId);
  return rows.map((row) => ({
    principalKind: str(row, 'principal_kind') as PrincipalKind,
    principalId: str(row, 'principal_id'),
    name: strOrNull(row, 'name'),
    // An account's description may be empty or longer than the entry allows.
    detail: strOrNull(row, 'detail')?.slice(0, 254) || null,
    disabled: num(row, 'disabled') !== 0,
    role: str(row, 'role') as WorkspaceRole,
    grantedAt: str(row, 'granted_at'),
  }));
}
function grantTarget(db: SqlConnection, kind: PrincipalKind, id: string): 'ok' | 'admin' | 'missing' {
  const row =
    kind === 'user'
      ? db.prepare('SELECT role FROM access_users WHERE id=?').get(id)
      : db.prepare("SELECT 'none' AS role FROM access_service_accounts WHERE id=?").get(id);
  if (!row) return 'missing';
  return row.role === 'none' ? 'ok' : 'admin';
}
export function putGrant(
  db: SqlConnection,
  actor: Actor,
  grant: { kind: PrincipalKind; principalId: string; workspaceId: string; role: WorkspaceRole },
  now: string,
): WorkspaceAccessRow | Refused {
  if (!requireAdmin(db, actor)) return refuse('forbidden');
  const workspace = db.prepare('SELECT id FROM workspaces WHERE id=? AND retired=0').get(grant.workspaceId);
  const target = grantTarget(db, grant.kind, grant.principalId);
  if (!workspace || target === 'missing') return refuse('not_found');
  if (target === 'admin') return refuse('invalid');
  db.prepare('DELETE FROM access_grants WHERE principal_kind=? AND principal_id=? AND workspace_id=?').run(
    grant.kind,
    grant.principalId,
    grant.workspaceId,
  );
  db.prepare(
    'INSERT INTO access_grants(principal_kind,principal_id,workspace_id,role,granted_at) VALUES(?,?,?,?,?)',
  ).run(grant.kind, grant.principalId, grant.workspaceId, grant.role, now);
  audit(
    db,
    actor,
    {
      action: 'grant.put',
      targetKind: grant.kind,
      targetId: grant.principalId,
      workspaceId: grant.workspaceId,
      detail: grant.role,
    },
    now,
  );
  return accessEntry(db, grant.kind, grant.principalId, grant.workspaceId)!;
}
export function deleteGrant(
  db: SqlConnection,
  actor: Actor,
  grant: { kind: PrincipalKind; principalId: string; workspaceId: string },
  now: string,
): typeof done | Refused {
  if (!requireAdmin(db, actor)) return refuse('forbidden');
  const removed = db
    .prepare('DELETE FROM access_grants WHERE principal_kind=? AND principal_id=? AND workspace_id=?')
    .run(grant.kind, grant.principalId, grant.workspaceId);
  if (Number(removed.changes) === 0) return refuse('not_found');
  audit(
    db,
    actor,
    {
      action: 'grant.delete',
      targetKind: grant.kind,
      targetId: grant.principalId,
      workspaceId: grant.workspaceId,
      detail: null,
    },
    now,
  );
  return done;
}
