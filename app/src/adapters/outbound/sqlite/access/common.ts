import type { SqlConnection, SqlRow } from '../connection.js';
import type { Actor } from '../../../../ports/access.js';
import type { PrincipalRecord } from '../../../../domain/access/index.js';
import type { PrincipalKind } from '../../../../domain/access/index.js';

export const GRANT_LIMIT = 1000;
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

const GRANTS =
  'SELECT g.workspace_id,w.organization_id,g.role FROM access_grants g JOIN workspaces w ON w.id=g.workspace_id AND w.retired=0 WHERE g.principal_kind=? AND g.principal_id=? ORDER BY g.workspace_id LIMIT ' +
  GRANT_LIMIT;

/** The principal as it stands now, or null when it is unknown or disabled. */
export function loadPrincipal(db: SqlConnection, kind: PrincipalKind, id: string): PrincipalRecord | null {
  const person =
    kind === 'user'
      ? db.prepare('SELECT id,email,name,role,disabled FROM access_users WHERE id=?').get(id)
      : db
          .prepare("SELECT id,NULL AS email,name,'none' AS role,disabled FROM access_service_accounts WHERE id=?")
          .get(id);
  if (!person || num(person, 'disabled') !== 0) return null;
  const settings = db.prepare('SELECT default_role FROM access_settings WHERE id=1').get();
  const grants = db
    .prepare(GRANTS)
    .all(kind, id)
    .map((row) => ({
      workspaceId: str(row, 'workspace_id'),
      organizationId: str(row, 'organization_id'),
      role: str(row, 'role') as 'member' | 'viewer',
    }));
  return {
    kind,
    id,
    name: strOrNull(person, 'name'),
    email: strOrNull(person, 'email'),
    installationRole: str(person, 'role') as PrincipalRecord['installationRole'],
    defaultRole: settings?.default_role === 'viewer' ? 'viewer' : 'none',
    grants,
  };
}
