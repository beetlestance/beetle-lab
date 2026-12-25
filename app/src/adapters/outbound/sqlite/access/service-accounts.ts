/** Decision 077: registered machine identities and, since 094, the protected environments each may run. */
import type { Actor, Refused, ServiceAccountRow } from '../../../../ports/access.js';
import type { SqlConnection } from '../connection.js';
import { audit, LIST_LIMIT, num, requireAdmin, str, strOrNull } from './common.js';
import { accountEnvironments, mayList, setAccountEnvironments } from './environments.js';

const refuse = (refused: Refused['refused']): Refused => ({ refused });
const done = { done: true } as const;

const ACCOUNT = `SELECT a.id,a.name,a.description,a.subject,a.client_id,a.disabled,a.created_at,a.last_seen_at,(SELECT COUNT(*) FROM access_grants g JOIN workspaces w ON w.id=g.workspace_id AND w.retired=0 WHERE g.principal_kind='service_account' AND g.principal_id=a.id) AS grants,(SELECT COUNT(*) FROM access_organization_grants g JOIN organizations o ON o.id=g.organization_id AND o.retired=0 WHERE g.principal_kind='service_account' AND g.principal_id=a.id) AS organizations FROM access_service_accounts a`;
function toAccount(db: SqlConnection, row: Parameters<typeof str>[0]): ServiceAccountRow {
  return {
    protectedEnvironmentIds: accountEnvironments(db, str(row, 'id')),
    id: str(row, 'id'),
    name: str(row, 'name'),
    description: str(row, 'description'),
    subject: strOrNull(row, 'subject'),
    clientId: strOrNull(row, 'client_id'),
    disabled: num(row, 'disabled') !== 0,
    createdAt: str(row, 'created_at'),
    lastSeenAt: strOrNull(row, 'last_seen_at'),
    grantCount: num(row, 'grants'),
    organizationGrantCount: num(row, 'organizations'),
  };
}
const account = (db: SqlConnection, id: string) => {
  const row = db.prepare(`${ACCOUNT} WHERE a.id=?`).get(id);
  return row && toAccount(db, row);
};
export function listServiceAccounts(db: SqlConnection): { items: ServiceAccountRow[]; truncated: boolean } {
  const rows = db.prepare(`${ACCOUNT} ORDER BY a.name LIMIT ${LIST_LIMIT + 1}`).all();
  const items = rows.slice(0, LIST_LIMIT).map((row) => toAccount(db, row));
  return { items, truncated: rows.length > LIST_LIMIT };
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
type AccountChange = {
  name?: string;
  description?: string;
  disabled?: boolean;
  protectedEnvironmentIds?: string[];
  expectedProtectedEnvironmentIds?: string[];
};
const lowered = (ids: readonly string[]): string[] => [...new Set(ids.map((id) => id.toLowerCase()))].sort();
/** The list is replaced whole, so a save must name the one it was made from: an old dialog brings nothing back. */
function listRefusal(db: SqlConnection, id: string, change: AccountChange): Refused['refused'] | null {
  if (!change.expectedProtectedEnvironmentIds) return 'invalid';
  const expected = lowered(change.expectedProtectedEnvironmentIds);
  if (expected.join() !== lowered(accountEnvironments(db, id)).join()) return 'conflict';
  return mayList(db, id, lowered(change.protectedEnvironmentIds!)) ? null : 'invalid';
}
/** Why a change is refused; decided before anything is written, since a refusal does not roll back. */
function patchRefusal(
  db: SqlConnection,
  actor: Actor,
  current: ServiceAccountRow,
  change: AccountChange,
): Refused['refused'] | null {
  if (taken(db, change.name ?? current.name, null, null, current.id)) return 'conflict';
  if (!change.protectedEnvironmentIds) return change.expectedProtectedEnvironmentIds ? 'invalid' : null;
  // Decision 094: what a machine may run is chosen in a browser session, never by a bearer.
  if (actor.via !== 'session' && actor.via !== 'local') return 'forbidden';
  return listRefusal(db, current.id, change);
}
export function patchServiceAccount(
  db: SqlConnection,
  actor: Actor,
  id: string,
  change: AccountChange,
  now: string,
): ServiceAccountRow | Refused {
  if (!requireAdmin(db, actor)) return refuse('forbidden');
  const current = account(db, id);
  if (!current) return refuse('not_found');
  const refusal = patchRefusal(db, actor, current, change);
  if (refusal) return refuse(refusal);
  writeAccount(db, actor, current, change, now);
  const ids = change.protectedEnvironmentIds;
  if (ids) setAccountEnvironments(db, actor, current.id, lowered(ids), now);
  return account(db, id)!;
}
function writeAccount(
  db: SqlConnection,
  actor: Actor,
  current: ServiceAccountRow,
  change: AccountChange,
  now: string,
): void {
  const name = change.name ?? current.name;
  const disabled = change.disabled ?? current.disabled;
  db.prepare('UPDATE access_service_accounts SET name=?,description=?,disabled=? WHERE id=?').run(
    name,
    change.description ?? current.description,
    disabled ? 1 : 0,
    current.id,
  );
  const action =
    disabled === current.disabled
      ? 'service_account.update'
      : disabled
        ? 'service_account.disable'
        : 'service_account.enable';
  audit(
    db,
    actor,
    { action, targetKind: 'service_account', targetId: current.id, workspaceId: null, detail: name },
    now,
  );
}
export function deleteServiceAccount(db: SqlConnection, actor: Actor, id: string, now: string): typeof done | Refused {
  if (!requireAdmin(db, actor)) return refuse('forbidden');
  const current = account(db, id);
  if (!current) return refuse('not_found');
  setAccountEnvironments(db, actor, current.id, [], now);
  for (const table of ['access_grants', 'access_organization_grants'])
    db.prepare(`DELETE FROM ${table} WHERE principal_kind='service_account' AND principal_id=?`).run(id);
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
