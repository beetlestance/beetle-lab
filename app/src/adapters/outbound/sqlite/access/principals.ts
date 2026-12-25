import { timingSafeEqual } from 'node:crypto';
import type { SqlConnection } from '../connection.js';
import type { PrincipalRecord } from '../../../../domain/access/index.js';
import type { Identity, MachineClaims, NewSession, OwnerClaim, SignInResult } from '../../../../ports/access.js';
import { audit, emailKey, loadPrincipal, num, str, strOrNull, SYSTEM } from './common.js';
import { permissionsOf, PLAIN_ONLY } from './permissions.js';
import { PROVIDER_PERMISSIONS } from '../../../../domain/access/index.js';

const TOUCH_MS = 60_000;
const SEEN_LIMIT = 100;
const SESSIONS_PER_USER = 20;
const stale = (last: string | null, now: string): boolean =>
  last === null || Date.parse(now) - Date.parse(last) >= TOUCH_MS;

export function authSession(db: SqlConnection, digest: string, now: string): PrincipalRecord | null {
  const row = db.prepare('SELECT user_id,csrf_token,expires_at FROM access_sessions WHERE digest=?').get(digest);
  if (!row || str(row, 'expires_at') <= now) return null;
  const principal = loadPrincipal(db, 'user', str(row, 'user_id'));
  return (
    principal && { ...principal, session: { csrfToken: str(row, 'csrf_token'), expiresAt: str(row, 'expires_at') } }
  );
}

/** A personal token: valid only while unrevoked, unexpired and its owner is an active user; roles are the owner's now. */
export function authToken(db: SqlConnection, digest: string, now: string): PrincipalRecord | null {
  const row = db
    .prepare(
      'SELECT id,user_id,token_sha256,expires_at,revoked_at,last_used_at,can_run,can_edit,can_settings,can_agents,client_id,access_expires_at FROM access_tokens WHERE token_sha256=?',
    )
    .get(digest);
  if (!row || !timingSafeEqual(Buffer.from(str(row, 'token_sha256')), Buffer.from(digest))) return null;
  if (row.revoked_at !== null || (row.expires_at !== null && str(row, 'expires_at') <= now)) return null;
  // Decision 082: a connection's access token is short-lived, and is good over MCP only.
  const connection = strOrNull(row, 'client_id') !== null;
  if (connection && str(row, 'access_expires_at') <= now) return null;
  const principal = loadPrincipal(db, 'user', str(row, 'user_id'));
  if (!principal) return null;
  if (stale(strOrNull(row, 'last_used_at'), now))
    db.prepare('UPDATE access_tokens SET last_used_at=? WHERE id=?').run(now, str(row, 'id'));
  return { ...principal, tokenId: str(row, 'id'), permissions: permissionsOf(row), connection };
}

/** Decision 081: what a provider's token may ask for. */
const provided = (principal: PrincipalRecord | null): PrincipalRecord | null =>
  principal && { ...principal, permissions: PROVIDER_PERMISSIONS };

function noteMachine(db: SqlConnection, claims: MachineClaims, now: string): void {
  const seen = db.prepare('SELECT last_seen_at FROM access_seen_machines WHERE subject=?').get(claims.subject);
  if (seen) {
    // At most one write a minute per subject, so a flood of valid but unregistered tokens is not a write flood.
    if (!stale(strOrNull(seen, 'last_seen_at'), now)) return;
    db.prepare(
      'UPDATE access_seen_machines SET attempts=attempts+1,last_seen_at=?,client_id=?,display_name=? WHERE subject=?',
    ).run(now, claims.clientId, claims.displayName, claims.subject);
    return;
  }
  db.prepare(
    'INSERT INTO access_seen_machines(subject,client_id,display_name,first_seen_at,last_seen_at,attempts) VALUES(?,?,?,?,?,1)',
  ).run(claims.subject, claims.clientId, claims.displayName, now, now);
  db.prepare(
    `DELETE FROM access_seen_machines WHERE subject NOT IN (SELECT subject FROM access_seen_machines ORDER BY last_seen_at DESC LIMIT ${SEEN_LIMIT})`,
  ).run();
}

/** A verified provider token: a known user by issuer and subject, a registered service account, or a "seen" note and null. */
export function authMachine(db: SqlConnection, claims: MachineClaims, now: string): PrincipalRecord | null {
  const user = db
    .prepare('SELECT id FROM access_users WHERE issuer=? AND subject=?')
    .get(claims.issuer, claims.subject);
  if (user) return provided(loadPrincipal(db, 'user', str(user, 'id')));
  const account = db
    .prepare('SELECT id,last_seen_at FROM access_service_accounts WHERE subject IS NOT NULL AND subject=?')
    .get(claims.subject);
  if (account) {
    if (stale(strOrNull(account, 'last_seen_at'), now))
      db.prepare('UPDATE access_service_accounts SET last_seen_at=? WHERE id=?').run(now, str(account, 'id'));
    return provided(loadPrincipal(db, 'service_account', str(account, 'id')));
  }
  noteMachine(db, claims, now);
  return null;
}

export function logout(db: SqlConnection, digest: string): void {
  db.prepare('DELETE FROM access_sessions WHERE digest=?').run(digest);
}

/** The loopback profile's implicit owner: one user row that tokens can belong to. */
export function ensureLocalOwner(db: SqlConnection, now: string): PrincipalRecord {
  let owner = db.prepare("SELECT id FROM access_users WHERE role='owner'").get();
  if (!owner) {
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO access_users(id,issuer,subject,email,name,role,disabled,created_at) VALUES(?,'beetle:local','owner',NULL,'Local owner','owner',0,?)",
    ).run(id, now);
    owner = { id };
  }
  return loadPrincipal(db, 'user', str(owner, 'id'))!;
}

/**
 * Decisions 079 and 081: with sign-in on a provider, permissions beyond Read and Run tests stay only on a token made
 * in a signed-in session. One made while anyone on this machine was the Owner loses them at every such start,
 * whoever owns it by then; `session_made` says how each token was made, since the audit list forgets (decision 101).
 */
export function dropLocalManage(db: SqlConnection, now: string): void {
  const tokens = db
    .prepare(
      'SELECT t.id FROM access_tokens t WHERE t.session_made=0 AND (t.can_edit=1 OR t.can_settings=1 OR t.can_agents=1)',
    )
    .all();
  for (const token of tokens) {
    const id = str(token, 'id');
    db.prepare(`UPDATE access_tokens SET ${PLAIN_ONLY} WHERE id=?`).run(id);
    const entry = { action: 'token.manage_removed', targetKind: 'token', targetId: id, workspaceId: null };
    audit(db, SYSTEM, { ...entry, detail: 'Not made in a signed-in session' }, now);
  }
}

const sameEmail = (left: string | null, right: string): boolean =>
  left !== null && left.toLowerCase() === right.toLowerCase();

/**
 * The token's issuer against the configured one, exactly, but for one spelling: an issuer configured without a path
 * is held as a URL, which adds a `/` that the provider's `iss` need not have.
 */
function sameIssuer(issuer: string, configured: string): boolean {
  return issuer === configured || (configured === `${new URL(configured).origin}/` && `${issuer}/` === configured);
}

/** Decision 058 rules kept: the configured owner email, verified, at the configured issuer. */
function claimPending(db: SqlConnection, claim: OwnerClaim): boolean {
  const owner = db.prepare("SELECT issuer FROM access_users WHERE role='owner'").get();
  const settings = db.prepare('SELECT owner_claim_issuer,owner_claim_email FROM access_settings WHERE id=1').get();
  if (!owner || owner.issuer === 'beetle:local') return true;
  return !(
    settings &&
    settings.owner_claim_issuer === claim.issuer &&
    sameEmail(strOrNull(settings, 'owner_claim_email'), claim.email)
  );
}

function takeOwnership(db: SqlConnection, userId: string, claim: OwnerClaim, now: string): void {
  const previous = db.prepare("SELECT id,issuer FROM access_users WHERE role='owner' AND id<>?").get(userId);
  if (previous && previous.issuer === 'beetle:local') {
    db.prepare(`UPDATE access_tokens SET user_id=?,${PLAIN_ONLY} WHERE user_id=?`).run(userId, str(previous, 'id'));
    db.prepare('DELETE FROM access_users WHERE id=?').run(str(previous, 'id'));
  } else if (previous) db.prepare("UPDATE access_users SET role='admin' WHERE id=?").run(str(previous, 'id'));
  db.prepare("UPDATE access_users SET role='owner' WHERE id=?").run(userId);
  db.prepare('UPDATE access_settings SET owner_claim_issuer=?,owner_claim_email=? WHERE id=1').run(
    claim.issuer,
    claim.email,
  );
  audit(
    db,
    SYSTEM,
    { action: 'owner.claim', targetKind: 'user', targetId: userId, workspaceId: null, detail: null },
    now,
  );
}

function startSession(db: SqlConnection, userId: string, session: NewSession, now: string): void {
  db.prepare('DELETE FROM access_sessions WHERE expires_at<=?').run(now);
  db.prepare(
    `DELETE FROM access_sessions WHERE user_id=? AND digest NOT IN (SELECT digest FROM access_sessions WHERE user_id=? ORDER BY issued_at DESC LIMIT ${SESSIONS_PER_USER - 1})`,
  ).run(userId, userId);
  db.prepare('INSERT INTO access_sessions(digest,user_id,csrf_token,issued_at,expires_at) VALUES(?,?,?,?,?)').run(
    session.digest,
    userId,
    session.csrfToken,
    now,
    session.expiresAt,
  );
}

function upsertUser(
  db: SqlConnection,
  identity: Identity,
  now: string,
): { id: string; created: boolean; disabled: boolean } {
  // The last verified address stays for display; only one this sign-in verified can be added to an organisation.
  const email = identity.emailVerified ? identity.email : null;
  const key = email === null ? null : emailKey(email);
  const row = db
    .prepare('SELECT id,disabled FROM access_users WHERE issuer=? AND subject=?')
    .get(identity.issuer, identity.subject);
  if (row) {
    db.prepare(
      'UPDATE access_users SET email=COALESCE(?,email),email_key=?,name=COALESCE(?,name),last_sign_in_at=? WHERE id=?',
    ).run(email, key, identity.name, now, str(row, 'id'));
    return { id: str(row, 'id'), created: false, disabled: num(row, 'disabled') !== 0 };
  }
  const id = crypto.randomUUID();
  db.prepare(
    "INSERT INTO access_users(id,issuer,subject,email,email_key,name,role,disabled,created_at,last_sign_in_at) VALUES(?,?,?,?,?,?,'none',0,?,?)",
  ).run(id, identity.issuer, identity.subject, email, key, identity.name, now, now);
  return { id, created: true, disabled: false };
}

/**
 * A verified sign-in. Anyone the provider admits becomes a user on first sign-in, with no access until
 * granted; the configured owner email, verified, claims ownership while the claim is pending.
 */
export function signIn(
  db: SqlConnection,
  identity: Identity,
  claim: OwnerClaim,
  session: NewSession,
  now: string,
): SignInResult {
  const wantsOwnership =
    sameIssuer(identity.issuer, claim.issuer) && sameEmail(identity.email, claim.email) && claimPending(db, claim);
  if (wantsOwnership && !identity.emailVerified) return { refused: 'email_unverified' };
  const existing = db
    .prepare('SELECT disabled FROM access_users WHERE issuer=? AND subject=?')
    .get(identity.issuer, identity.subject);
  if (existing && num(existing, 'disabled') !== 0) return { refused: 'disabled' };
  const user = upsertUser(db, identity, now);
  if (user.created)
    audit(
      db,
      SYSTEM,
      { action: 'user.create', targetKind: 'user', targetId: user.id, workspaceId: null, detail: null },
      now,
    );
  if (wantsOwnership) takeOwnership(db, user.id, claim, now);
  startSession(db, user.id, session, now);
  audit(
    db,
    SYSTEM,
    { action: 'user.sign_in', targetKind: 'user', targetId: user.id, workspaceId: null, detail: null },
    now,
  );
  return { userId: user.id };
}
