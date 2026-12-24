import type { SqlConnection } from '../connection.js';
import type { AccessVia } from '../../../../domain/access/index.js';
import type { Actor } from '../../../../ports/access.js';
import type { Acting } from './acting.js';

/** Decision 077: who created or started a resource. Ids are stored; names are resolved on each read. */
export type AttributedKind = 'run' | 'suite' | 'revision' | 'input' | 'export';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME_LIMIT = 128;

/** The worker runs one operation at a time, so the caller of that operation is plain module state. */
let acting: Omit<Acting, 'via'> | undefined;
/** How the caller of that operation reached the backend; undefined when nobody said, which grants nothing. */
let via: AccessVia | undefined;

const VIA: readonly AccessVia[] = ['local', 'session', 'token', 'idp_token'];
function captureVia(input: unknown): AccessVia | undefined {
  const value = input && typeof input === 'object' ? (input as { via?: unknown }).via : undefined;
  return VIA.find((candidate) => candidate === value);
}

function captureActing(input: unknown): Omit<Acting, 'via'> | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const { kind, id, tokenId } = input as Record<string, unknown>;
  if ((kind !== 'user' && kind !== 'service_account') || typeof id !== 'string' || !UUID.test(id)) return undefined;
  return { kind, id, tokenId: typeof tokenId === 'string' && UUID.test(tokenId) ? tokenId : null };
}

export function withActing<T>(input: unknown, work: () => T): T {
  acting = captureActing(input);
  via = captureVia(input);
  try {
    return work();
  } finally {
    acting = undefined;
    via = undefined;
  }
}

/**
 * Whether a person is at the other end: the loopback browser or a signed-in session. A personal token, a provider
 * token, a machine identity and a call that names no caller are not.
 */
export function actingPerson(): boolean {
  return via === 'local' || via === 'session';
}

/**
 * The registered machine identity whose provider token made this operation, else null: never a person, a personal
 * token or a sign-in connection.
 */
export function actingServiceAccount(): string | null {
  return via === 'idp_token' && acting?.kind === 'service_account' && acting.tokenId === null ? acting.id : null;
}

/** The caller recorded for this operation; undefined for loopback and system work. */
export function actingCaller(): { readonly kind: 'user' | 'service_account'; readonly id: string } | undefined {
  return acting;
}

/**
 * Who an audit row of this operation names: the caller as they arrived, the implicit Owner for the loopback browser,
 * or the system when nobody asked.
 */
export function actingActor(db: SqlConnection): Actor {
  if (acting && via) {
    const { kind, id, tokenId } = acting;
    return { kind, id, name: null, via, ...(tokenId ? { tokenId } : {}) };
  }
  if (via === 'local') return implicitOwner(db);
  return { kind: 'system', id: null, name: null, via: 'session' };
}
/** The loopback browser names no caller; its changes are the Owner's, as the access routes record them. */
function implicitOwner(db: SqlConnection): Actor {
  const owner = db.prepare("SELECT id,coalesce(name,email) AS name FROM access_users WHERE role='owner'").get() as
    { id?: string; name?: string | null } | undefined;
  return { kind: 'user', id: owner?.id ?? null, name: owner?.name ?? null, via: 'local' };
}

/** The signed-in person behind the operation being run; null for a service account, loopback or system work. */
export function actingUser(): string | null {
  return acting?.kind === 'user' ? acting.id.toLowerCase() : null;
}

/** Called inside the transaction that creates the resource; loopback and system work record nothing. */
export function recordAttribution(db: SqlConnection, kind: AttributedKind, resourceId: string): void {
  if (!acting) return;
  db.prepare(
    'INSERT INTO access_attribution(resource_kind,resource_id,principal_kind,principal_id,token_id) VALUES(?,?,?,?,?)',
  ).run(kind, resourceId.toLowerCase(), acting.kind, acting.id, acting.tokenId);
}

function printable(value: string): string {
  return value.replace(/\p{Cc}/gu, ' ').slice(0, NAME_LIMIT);
}

/** Display names for the recorded creators of these resources; resources without a record are absent. */
export function creatorNames(db: SqlConnection, kind: AttributedKind, ids: readonly string[]): Map<string, string> {
  if (ids.length === 0) return new Map();
  const rows = db
    .prepare(
      `SELECT a.resource_id AS resource_id,a.principal_id AS principal_id,
      coalesce(u.name,u.email,s.name) AS who,t.name AS token
      FROM access_attribution a
      LEFT JOIN access_users u ON a.principal_kind='user' AND u.id=a.principal_id
      LEFT JOIN access_service_accounts s ON a.principal_kind='service_account' AND s.id=a.principal_id
      LEFT JOIN access_tokens t ON t.id=a.token_id
      WHERE a.resource_kind=? AND a.resource_id IN (${ids.map(() => '?').join(',')})`,
    )
    .all(kind, ...ids.map((id) => id.toLowerCase()));
  return new Map(
    rows.map((row) => {
      const who = typeof row.who === 'string' ? row.who : String(row.principal_id);
      const via = typeof row.token === 'string' ? ` via token ${row.token}` : '';
      return [String(row.resource_id), printable(who + via)];
    }),
  );
}

/** The record with its creator's current name in `field`, or unchanged when nobody was recorded. */
export function attributed<T extends { id: string }, K extends keyof T>(
  db: SqlConnection,
  kind: AttributedKind,
  records: readonly T[],
  field: K,
): T[] {
  const names = creatorNames(
    db,
    kind,
    records.map((record) => record.id),
  );
  return records.map((record) => {
    const name = names.get(record.id);
    return name === undefined ? record : { ...record, [field]: name };
  });
}

export function attributedOne<T extends { id: string }, K extends keyof T>(
  db: SqlConnection,
  kind: AttributedKind,
  record: T,
  field: K,
): T {
  return attributed(db, kind, [record], field)[0]!;
}
