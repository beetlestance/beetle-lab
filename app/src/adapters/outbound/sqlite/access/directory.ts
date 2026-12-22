import type { SqlConnection } from '../connection.js';
import type { Actor, Refused, ServiceAccountRow, UserRow, WorkspaceAccessRow } from '../../../../ports/access.js';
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

const ACCOUNT =
  "SELECT a.id,a.name,a.description,a.subject,a.client_id,a.disabled,a.created_at,a.last_seen_at,(SELECT COUNT(*) FROM access_grants g WHERE g.principal_kind='service_account' AND g.principal_id=a.id) AS grants FROM access_service_accounts a";
function toAccount(row: Parameters<typeof str>[0]): ServiceAccountRow {
  return {
    id: str(row, 'id'),
    name: str(row, 'name'),
    description: str(row, 'description'),
    subject: strOrNull(row, 'subject'),
    clientId: strOrNull(row, 'client_id'),
    disabled: num(row, 'disabled') !== 0,
    createdAt: str(row, 'created_at'),
    lastSeenAt: strOrNull(row, 'last_seen_at'),
    grantCount: num(row, 'grants'),
  };
}
const account = (db: SqlConnection, id: string) => {
  const row = db.prepare(`${ACCOUNT} WHERE a.id=?`).get(id);
  return row && toAccount(row);
};
export function listServiceAccounts(db: SqlConnection): { items: ServiceAccountRow[]; truncated: boolean } {
  const rows = db.prepare(`${ACCOUNT} ORDER BY a.name LIMIT ${LIST_LIMIT + 1}`).all();
  return { items: rows.slice(0, LIST_LIMIT).map(toAccount), truncated: rows.length > LIST_LIMIT };
}
function taken(
  db: SqlConnection,
  name: string,
  subject: string | null,
  clientId: string | null,
  except: string,
): boolean {
  const row = db
    .prepare(
      'SELECT id FROM access_service_accounts WHERE id<>? AND (name=? OR (subject IS NOT NULL AND subject=?) OR (client_id IS NOT NULL AND client_id=?))',
    )
    .get(except, name, subject ?? '', clientId ?? '');
  return row !== undefined;
}
export function createServiceAccount(
  db: SqlConnection,
  actor: Actor,
  input: { name: string; description: string; subject?: string; clientId?: string },
  id: string,
  now: string,
): ServiceAccountRow | Refused {
  if (!requireAdmin(db, actor)) return refuse('forbidden');
  const { subject = null, clientId = null } = input;
  // Matching is by `sub` alone: a client id is a label, since any token of that client carries it.
  if (subject === null) return refuse('invalid');
  if (taken(db, input.name, subject, clientId, id)) return refuse('conflict');
  db.prepare(
    'INSERT INTO access_service_accounts(id,name,description,subject,client_id,disabled,created_at) VALUES(?,?,?,?,?,0,?)',
  ).run(id, input.name, input.description, subject, clientId, now);
  db.prepare('DELETE FROM access_seen_machines WHERE subject=?').run(subject);
  audit(
    db,
    actor,
    {
      action: 'service_account.create',
      targetKind: 'service_account',
      targetId: id,
      workspaceId: null,
      detail: input.name,
    },
    now,
  );
  return account(db, id)!;
}
export function patchServiceAccount(
  db: SqlConnection,
  actor: Actor,
  id: string,
  change: { name?: string; description?: string; disabled?: boolean },
  now: string,
): ServiceAccountRow | Refused {
  if (!requireAdmin(db, actor)) return refuse('forbidden');
  const current = account(db, id);
  if (!current) return refuse('not_found');
  const name = change.name ?? current.name;
  if (taken(db, name, null, null, id)) return refuse('conflict');
  const disabled = change.disabled ?? current.disabled;
  db.prepare('UPDATE access_service_accounts SET name=?,description=?,disabled=? WHERE id=?').run(
    name,
    change.description ?? current.description,
    disabled ? 1 : 0,
    id,
  );
  const action =
    disabled === current.disabled
      ? 'service_account.update'
      : disabled
        ? 'service_account.disable'
        : 'service_account.enable';
  audit(db, actor, { action, targetKind: 'service_account', targetId: id, workspaceId: null, detail: name }, now);
  return account(db, id)!;
}
export function deleteServiceAccount(db: SqlConnection, actor: Actor, id: string, now: string): typeof done | Refused {
  if (!requireAdmin(db, actor)) return refuse('forbidden');
  const current = account(db, id);
  if (!current) return refuse('not_found');
  db.prepare("DELETE FROM access_grants WHERE principal_kind='service_account' AND principal_id=?").run(id);
  db.prepare('DELETE FROM access_service_accounts WHERE id=?').run(id);
  audit(
    db,
    actor,
    {
      action: 'service_account.delete',
      targetKind: 'service_account',
      targetId: id,
      workspaceId: null,
      detail: current.name,
    },
    now,
  );
  return done;
}
export function listSeenMachines(db: SqlConnection) {
  return db
    .prepare(
      'SELECT subject,client_id,display_name,first_seen_at,last_seen_at,attempts FROM access_seen_machines ORDER BY last_seen_at DESC LIMIT 100',
    )
    .all()
    .map((row) => ({
      subject: str(row, 'subject'),
      clientId: strOrNull(row, 'client_id'),
      displayName: strOrNull(row, 'display_name'),
      firstSeenAt: str(row, 'first_seen_at'),
      lastSeenAt: str(row, 'last_seen_at'),
      attempts: num(row, 'attempts'),
    }));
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
