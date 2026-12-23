import type { AgentCredential, AgentEnrolment, AgentRecord } from '../../../../ports/agents.js';
import type { SqlConnection, SqlRow } from '../connection.js';
import { StorageError } from '../protocol.js';
import { AGENT_LIMIT, PERSONAL_AGENT_LIMIT, PERSONAL_AGENT_TOTAL } from './limits.js';
import { audit, SYSTEM } from '../access/common.js';

const text = (row: SqlRow, key: string): string | null => (row[key] as string | null) ?? null;
/** Runs still going that are charged to the row's journal; the bundled agent also owns unbound ones. */
const active = `(SELECT count(*) FROM execution_records e JOIN runs r ON r.id=e.run_id
  WHERE e.execution_charged=1 AND r.state IN ('dispatching','active','finalizing') AND
  CASE WHEN a.kind='remote' THEN e.journal_authority=a.journal_authority
  ELSE NOT EXISTS(SELECT 1 FROM agents x WHERE x.journal_authority=e.journal_authority) END) active_runs`;
const columns = `a.id,a.kind,a.name,a.labels_json,a.draining,a.journal_authority,a.release,a.created_at,
  a.last_seen_at,a.revoked_at,a.token_expires_at,a.owner_user_id,
  (SELECT coalesce(u.name,u.email,u.id) FROM access_users u WHERE u.id=a.owner_user_id) owner_name,${active}`;

function record(row: SqlRow): AgentRecord {
  return {
    id: row.id as string,
    kind: row.kind as AgentRecord['kind'],
    name: row.name as string,
    labels: JSON.parse(row.labels_json as string) as string[],
    draining: Number(row.draining) === 1,
    journalAuthority: text(row, 'journal_authority'),
    release: text(row, 'release'),
    createdAt: row.created_at as string,
    lastSeenAt: text(row, 'last_seen_at'),
    revokedAt: text(row, 'revoked_at'),
    tokenExpiresAt: text(row, 'token_expires_at'),
    activeRuns: Number(row.active_runs),
    ownerUserId: text(row, 'owner_user_id'),
    ownerName: text(row, 'owner_name'),
  };
}
/** Every agent that still exists, then as many of the most recently revoked as the reply holds. */
export function listAgents(db: SqlConnection): AgentRecord[] {
  const live = db
    .prepare(`SELECT ${columns} FROM agents a WHERE a.revoked_at IS NULL ORDER BY a.kind,a.created_at,a.id LIMIT ?`)
    .all(AGENT_LIMIT + PERSONAL_AGENT_TOTAL)
    .map(record);
  const revoked = db
    .prepare(`SELECT ${columns} FROM agents a WHERE a.revoked_at IS NOT NULL ORDER BY a.revoked_at DESC,a.id LIMIT ?`)
    .all(AGENT_LIMIT * 2 - live.length)
    .map(record);
  return [...live, ...revoked];
}
export function getAgent(db: SqlConnection, id: string): AgentRecord | null {
  const row = db.prepare(`SELECT ${columns} FROM agents a WHERE a.id=?`).get(id);
  return row ? record(row) : null;
}
function nameTaken(db: SqlConnection, name: string, except: string): boolean {
  return (
    db.prepare('SELECT 1 FROM agents WHERE name=? AND revoked_at IS NULL AND id<>?').get(name, except) !== undefined
  );
}
/** A place for one more agent: shared ones and personal ones are counted apart. */
function requireRoom(db: SqlConnection, userId: string | null): void {
  const count = (where: string, ...values: string[]) =>
    Number(db.prepare(`SELECT count(*) n FROM agents WHERE revoked_at IS NULL AND ${where}`).get(...values)?.n);
  if (userId === null) {
    if (count('owner_user_id IS NULL') >= AGENT_LIMIT) throw new StorageError('agent_limit');
    return;
  }
  if (count('owner_user_id=?', userId) >= PERSONAL_AGENT_LIMIT) throw new StorageError('personal_agent_limit');
  if (count('owner_user_id IS NOT NULL') >= PERSONAL_AGENT_TOTAL) throw new StorageError('personal_agent_total');
}
export function createAgent(
  db: SqlConnection,
  input: {
    id: string;
    name: string;
    labels: string[];
    ownerUserId: string | null;
    tokenDigest: string;
    expiresAt: string;
    now: string;
  },
): AgentRecord | null {
  requireRoom(db, input.ownerUserId);
  if (nameTaken(db, input.name, input.id)) return null;
  db.prepare(
    `INSERT INTO agents(id,kind,name,labels_json,owner_user_id,token_digest,token_expires_at,created_at)
     VALUES(?,'remote',?,?,?,?,?,?)`,
  ).run(
    input.id,
    input.name,
    JSON.stringify(input.labels),
    input.ownerUserId,
    input.tokenDigest,
    input.expiresAt,
    input.now,
  );
  return getAgent(db, input.id);
}
export function pendingAgent(db: SqlConnection, tokenDigest: string, now: string): { id: string; name: string } | null {
  const row = db
    .prepare(
      `SELECT id,name FROM agents WHERE token_digest=? AND token_expires_at>? AND public_key IS NULL
       AND revoked_at IS NULL`,
    )
    .get(tokenDigest, now);
  return row ? { id: row.id as string, name: row.name as string } : null;
}
/** A journal any agent or delivery already used never enrols again: old runs must not come back. */
function journalKnown(db: SqlConnection, authority: string): boolean {
  return (
    db.prepare('SELECT 1 FROM agents WHERE journal_authority=?').get(authority) !== undefined ||
    db.prepare('SELECT 1 FROM execution_records WHERE journal_authority=?').get(authority) !== undefined
  );
}
export function enrolAgent(db: SqlConnection, input: AgentEnrolment): { id: string } | null {
  const pending = pendingAgent(db, input.tokenDigest, input.now);
  if (!pending || journalKnown(db, input.journalAuthority)) return null;
  db.prepare(
    `UPDATE agents SET public_key=?,journal_authority=?,release=?,token_digest=NULL,token_expires_at=NULL,
     last_seen_at=? WHERE id=?`,
  ).run(input.publicKey, input.journalAuthority, input.release, input.now, pending.id);
  auditLink(db, 'enrolAgent', pending.id, input.now);
  return { id: pending.id };
}
export function agentCredential(db: SqlConnection, id: string): AgentCredential | null {
  const row = db
    .prepare("SELECT public_key,journal_authority,revoked_at FROM agents WHERE id=? AND kind='remote'")
    .get(id);
  if (!row || row.public_key === null) return null;
  return {
    id,
    publicKey: row.public_key as string,
    journalAuthority: row.journal_authority as string,
    revoked: row.revoked_at !== null,
  };
}
/** What an agent does on its own link has no signed-in actor: the row says `system`. */
function auditLink(db: SqlConnection, action: string, id: string, now: string): void {
  audit(db, SYSTEM, { action, targetKind: 'agent', targetId: id, workspaceId: null, detail: null }, now);
}
export function rotateKey(db: SqlConnection, id: string, publicKey: string, now: string): boolean {
  const changed = db
    .prepare('UPDATE agents SET public_key=? WHERE id=? AND public_key IS NOT NULL AND revoked_at IS NULL')
    .run(publicKey, id);
  if (Number(changed.changes) !== 1) return false;
  auditLink(db, 'rotateAgentKey', id, now);
  return true;
}
export function seenAgent(db: SqlConnection, id: string, release: string, now: string): null {
  db.prepare('UPDATE agents SET last_seen_at=?,release=? WHERE id=?').run(now, release, id);
  return null;
}
type AgentChange = { name?: string; labels?: string[]; draining?: boolean; ownerUserId?: string | null };
/** A revoked agent, a name in use, and the bundled agent's name or owner do not change. */
function mayChange(db: SqlConnection, current: AgentRecord, change: AgentChange): boolean {
  if (current.revokedAt !== null) return false;
  // The bundled agent is everyone's: exports run on it.
  if (change.ownerUserId && current.kind === 'bundled') return false;
  if (change.name === undefined) return true;
  return current.kind !== 'bundled' && !nameTaken(db, change.name, current.id);
}
export function updateAgent(db: SqlConnection, id: string, change: AgentChange): AgentRecord | null {
  const current = getAgent(db, id);
  if (!current || !mayChange(db, current, change)) return null;
  const owner = change.ownerUserId === undefined ? current.ownerUserId : change.ownerUserId;
  if (owner !== current.ownerUserId) requireRoom(db, owner);
  db.prepare('UPDATE agents SET name=?,labels_json=?,draining=?,owner_user_id=? WHERE id=?').run(
    change.name ?? current.name,
    JSON.stringify(change.labels ?? current.labels),
    Number(change.draining ?? current.draining),
    owner,
    id,
  );
  return getAgent(db, id);
}
/** Every journal of a revoked agent, however old: none of them may ever be asked of another agent. */
export function revokedAuthorities(db: SqlConnection): string[] {
  return db
    .prepare('SELECT journal_authority FROM agents WHERE revoked_at IS NOT NULL AND journal_authority IS NOT NULL')
    .all()
    .map((row) => row.journal_authority as string);
}
