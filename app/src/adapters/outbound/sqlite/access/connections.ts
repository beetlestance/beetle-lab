import type { SqlConnection } from '../connection.js';
import type { Actor, NewConnection, OAuthClient, Refresh, Refused } from '../../../../ports/access.js';
import { audit, loadPrincipal, num, str, SYSTEM } from './common.js';
import { PERMISSION_COLUMNS, permissionValues } from './permissions.js';
import { MAX_ACTIVE_TOKENS } from './tokens.js';

/** Every sign-in can bring a new client, so the table is bounded. */
const MAX_CLIENTS = 500;
const refuse = (refused: Refused['refused']): Refused => ({ refused });
const entry = (action: string, id: string, detail: string | null) => ({
  action,
  targetKind: 'token',
  targetId: id,
  workspaceId: null,
  detail,
});

/** Keeps a client once a person has connected it, forgetting the oldest one that no live connection belongs to. */
function keepClient(db: SqlConnection, client: OAuthClient, now: string): { done: true } | Refused {
  if (db.prepare('SELECT 1 FROM oauth_clients WHERE id=?').get(client.id)) return { done: true };
  if (num(db.prepare('SELECT COUNT(*) AS n FROM oauth_clients').get()!, 'n') >= MAX_CLIENTS) {
    const idle = db
      .prepare(
        'SELECT c.id FROM oauth_clients c WHERE NOT EXISTS (SELECT 1 FROM access_tokens t WHERE t.client_id=c.id AND t.revoked_at IS NULL AND t.expires_at>?) ORDER BY c.created_at,c.id LIMIT 1',
      )
      .get(now);
    if (!idle) return refuse('conflict');
    db.prepare('DELETE FROM oauth_clients WHERE id=?').run(str(idle, 'id'));
  }
  db.prepare('INSERT INTO oauth_clients(id,name,redirect_uris,created_at) VALUES(?,?,?,?)').run(
    client.id,
    client.name,
    JSON.stringify(client.redirectUris),
    now,
  );
  return { done: true };
}
export function getClient(db: SqlConnection, id: string): OAuthClient | null {
  const row = db.prepare('SELECT id,name,redirect_uris FROM oauth_clients WHERE id=?').get(id);
  if (!row) return null;
  return {
    id: str(row, 'id'),
    name: str(row, 'name'),
    redirectUris: JSON.parse(str(row, 'redirect_uris')) as string[],
  };
}
function replaceEarlier(db: SqlConnection, actor: Actor, connection: NewConnection, now: string): void {
  const earlier = db
    .prepare('SELECT id FROM access_tokens WHERE user_id=? AND client_id=? AND revoked_at IS NULL')
    .all(connection.userId, connection.client.id);
  for (const row of earlier) {
    db.prepare('UPDATE access_tokens SET revoked_at=? WHERE id=?').run(now, str(row, 'id'));
    audit(db, actor, entry('token.revoke', str(row, 'id'), 'Replaced by a new sign-in'), now);
  }
}
/** The audit row is a `token.create` made in the session that approved it, as for a personal token. */
export function createConnection(
  db: SqlConnection,
  actor: Actor,
  connection: NewConnection,
  now: string,
): { done: true } | Refused {
  if (!loadPrincipal(db, 'user', connection.userId)) return refuse('not_found');
  const kept = keepClient(db, connection.client, now);
  if ('refused' in kept) return kept;
  replaceEarlier(db, actor, connection, now);
  const active = db
    .prepare('SELECT COUNT(*) AS n FROM access_tokens WHERE user_id=? AND revoked_at IS NULL')
    .get(connection.userId);
  if (num(active!, 'n') >= MAX_ACTIVE_TOKENS) return refuse('conflict');
  db.prepare(
    `INSERT INTO access_tokens(id,user_id,name,prefix,token_sha256,created_at,expires_at,${PERMISSION_COLUMNS},client_id,access_expires_at,refresh_family_sha256,refresh_sha256,session_made) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    connection.id,
    connection.userId,
    connection.name,
    'sign-in',
    connection.accessDigest,
    now,
    connection.expiresAt,
    ...permissionValues(connection.permissions),
    connection.client.id,
    connection.accessExpiresAt,
    connection.familyDigest,
    connection.refreshDigest,
    actor.via === 'session' ? 1 : 0,
  );
  const detail = `Browser sign-in: ${connection.name}, expires ${connection.expiresAt}, may ${connection.permissions.join(' ')}`;
  audit(db, actor, entry('token.create', connection.id, detail), now);
  return { done: true };
}
/**
 * The family digest finds the connection; the second digest must be its current one. Anything else under the same
 * family is a refresh token that was already used, and both holders lose the connection.
 */
export function refreshConnection(db: SqlConnection, refresh: Refresh, now: string): { expiresAt: string } | Refused {
  const row = db
    .prepare(
      'SELECT id,user_id,client_id,refresh_sha256,expires_at,revoked_at FROM access_tokens WHERE refresh_family_sha256=?',
    )
    .get(refresh.familyDigest);
  if (!row || row.revoked_at !== null || str(row, 'expires_at') <= now) return refuse('invalid');
  if (str(row, 'client_id') !== refresh.clientId) return refuse('invalid');
  const id = str(row, 'id');
  if (str(row, 'refresh_sha256') !== refresh.refreshDigest) {
    db.prepare('UPDATE access_tokens SET revoked_at=? WHERE id=?').run(now, id);
    audit(db, SYSTEM, entry('token.revoke', id, 'An old refresh token was used again'), now);
    return refuse('invalid');
  }
  if (!loadPrincipal(db, 'user', str(row, 'user_id'))) return refuse('invalid');
  const expiresAt = str(row, 'expires_at');
  const accessExpiresAt = refresh.next.accessExpiresAt < expiresAt ? refresh.next.accessExpiresAt : expiresAt;
  db.prepare('UPDATE access_tokens SET token_sha256=?,access_expires_at=?,refresh_sha256=? WHERE id=?').run(
    refresh.next.accessDigest,
    accessExpiresAt,
    refresh.next.refreshDigest,
    id,
  );
  return { expiresAt };
}
