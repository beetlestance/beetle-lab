import type { SqlConnection } from '../connection.js';
import type { Actor, NewToken, Refused, TokenRow } from '../../../../ports/access.js';
import { audit, label, num, requireAdmin, str, strOrNull } from './common.js';
import { PERMISSION_COLUMNS, permissionsOf, permissionValues } from './permissions.js';

const refuse = (refused: Refused['refused']): Refused => ({ refused });
export const MAX_ACTIVE_TOKENS = 100;
const TOKEN =
  'SELECT t.id,t.name,t.prefix,t.user_id,t.created_at,t.expires_at,t.last_used_at,t.revoked_at,t.can_run,t.can_edit,t.can_settings,t.can_agents,t.client_id,u.name AS owner_name,u.email AS owner_email FROM access_tokens t JOIN access_users u ON u.id=t.user_id';
function toToken(row: Parameters<typeof str>[0]): TokenRow {
  return {
    id: str(row, 'id'),
    name: str(row, 'name'),
    prefix: str(row, 'prefix'),
    ownerId: str(row, 'user_id'),
    ownerName: label({ name: row.owner_name ?? null, email: row.owner_email ?? null }),
    createdAt: str(row, 'created_at'),
    expiresAt: strOrNull(row, 'expires_at'),
    lastUsedAt: strOrNull(row, 'last_used_at'),
    revokedAt: strOrNull(row, 'revoked_at'),
    permissions: permissionsOf(row),
    connection: strOrNull(row, 'client_id') !== null,
  };
}
export function listTokens(db: SqlConnection, userId: string | null): TokenRow[] {
  const rows =
    userId === null
      ? db.prepare(`${TOKEN} ORDER BY t.created_at DESC,t.id LIMIT 1000`).all()
      : db.prepare(`${TOKEN} WHERE t.user_id=? ORDER BY t.created_at DESC,t.id LIMIT 1000`).all(userId);
  return rows.map(toToken);
}
export function createToken(db: SqlConnection, actor: Actor, token: NewToken, now: string): TokenRow | Refused {
  const owner = db.prepare('SELECT disabled FROM access_users WHERE id=?').get(token.userId);
  if (!owner || num(owner, 'disabled') !== 0) return refuse('not_found');
  const active = db
    .prepare('SELECT COUNT(*) AS n FROM access_tokens WHERE user_id=? AND revoked_at IS NULL')
    .get(token.userId);
  if (num(active!, 'n') >= MAX_ACTIVE_TOKENS) return refuse('conflict');
  db.prepare(
    `INSERT INTO access_tokens(id,user_id,name,prefix,token_sha256,created_at,expires_at,${PERMISSION_COLUMNS},session_made) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    token.id,
    token.userId,
    token.name,
    token.prefix,
    token.digest,
    now,
    token.expiresAt,
    ...permissionValues(token.permissions),
    actor.via === 'session' ? 1 : 0,
  );
  audit(
    db,
    actor,
    {
      action: 'token.create',
      targetKind: 'token',
      targetId: token.id,
      workspaceId: null,
      detail: `${token.name}, expires ${token.expiresAt}, may ${token.permissions.join(' ')}`,
    },
    now,
  );
  return toToken(db.prepare(`${TOKEN} WHERE t.id=?`).get(token.id)!);
}
/** A user revokes its own tokens (`onlyUserId`); an Owner or Admin revokes any (`onlyUserId` null). */
export function revokeToken(
  db: SqlConnection,
  actor: Actor,
  tokenId: string,
  onlyUserId: string | null,
  now: string,
): { done: true } | Refused {
  if (onlyUserId === null && !requireAdmin(db, actor)) return refuse('forbidden');
  const row = db.prepare('SELECT user_id FROM access_tokens WHERE id=?').get(tokenId);
  if (!row || (onlyUserId !== null && row.user_id !== onlyUserId)) return refuse('not_found');
  db.prepare('UPDATE access_tokens SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(now, tokenId);
  audit(
    db,
    actor,
    { action: 'token.revoke', targetKind: 'token', targetId: tokenId, workspaceId: null, detail: null },
    now,
  );
  return { done: true };
}
