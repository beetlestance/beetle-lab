/** Decision 100: the people and service accounts of one organisation, and the roles each holds there. */
import type { MemberChange, MemberRef, MemberRow, Refused } from '../../../../ports/access.js';
import type { OrganizationRole, WorkspaceRole } from '../../../../domain/access/index.js';
import type { SqlConnection } from '../connection.js';
import { audit, authorityIn, emailKey, LIST_LIMIT, organizationRoleOf, str, strOrNull } from './common.js';
import type { Authority } from './common.js';
import { belongsTo, dropGrant, KNOWN, PEOPLE, person, PERSON, targetRefusal, whoKey, writeGrant } from './grants.js';
import type { At } from './grants.js';

/** Past this many roles on single workspaces the list is cut and says so. */
const WORKSPACE_ROLES = 2000;

const refuse = (refused: Refused['refused']): Refused => ({ refused });
const done = { done: true } as const;
const ORDER = 'ORDER BY g.principal_kind,g.principal_id';

type Listed = Omit<MemberRow, 'workspaces'> & { workspaces: MemberRow['workspaces'][number][] };

/** Everyone with a role in the organisation, on all of it or on some workspaces; never the Owner or an installation Admin. */
export function listMembers(db: SqlConnection, organizationId: string): { items: MemberRow[]; truncated: boolean } {
  const whole = db
    .prepare(
      `SELECT g.principal_kind,g.principal_id,g.role,${PERSON} FROM access_organization_grants g ${PEOPLE}
       WHERE g.organization_id=? AND ${KNOWN} ${ORDER} LIMIT ${LIST_LIMIT + 1}`,
    )
    .all(organizationId);
  const parts = db
    .prepare(
      `SELECT g.principal_kind,g.principal_id,g.role,g.workspace_id,w.name AS workspace_name,${PERSON}
       FROM access_grants g JOIN workspaces w ON w.id=g.workspace_id AND w.retired=0 ${PEOPLE}
       WHERE w.organization_id=? AND ${KNOWN} ${ORDER},w.name,w.id LIMIT ${WORKSPACE_ROLES + 1}`,
    )
    .all(organizationId);
  const members = new Map<string, Listed>();
  for (const row of whole)
    members.set(whoKey(row), {
      ...person(row),
      role: str(row, 'role') as OrganizationRole,
      lastSeenAt: strOrNull(row, 'seen_at'),
      workspaces: [],
    });
  for (const row of parts.slice(0, WORKSPACE_ROLES)) {
    const key = whoKey(row);
    const member = members.get(key) ?? {
      ...person(row),
      role: null,
      lastSeenAt: strOrNull(row, 'seen_at'),
      workspaces: [],
    };
    member.workspaces.push({
      workspaceId: str(row, 'workspace_id'),
      name: str(row, 'workspace_name'),
      role: str(row, 'role') as WorkspaceRole,
    });
    members.set(key, member);
  }
  const items = [...members.values()].sort(byName);
  return { items: items.slice(0, LIST_LIMIT), truncated: items.length > LIST_LIMIT || parts.length > WORKSPACE_ROLES };
}
const label = (member: Listed): string => (member.name ?? member.detail ?? '').toLowerCase();
function byName(left: Listed, right: Listed): number {
  if (left.principalKind !== right.principalKind) return left.principalKind === 'user' ? -1 : 1;
  return label(left) < label(right) ? -1 : label(left) > label(right) ? 1 : 0;
}

function activeOrganization(db: SqlConnection, id: string): boolean {
  return db.prepare('SELECT 1 AS found FROM organizations WHERE id=? AND retired=0').get(id) !== undefined;
}
function hasWorkspace(db: SqlConnection, organizationId: string, id: string): boolean {
  const row = db
    .prepare('SELECT 1 AS found FROM workspaces WHERE id=? AND organization_id=? AND retired=0')
    .get(id, organizationId);
  return row !== undefined;
}
/** What is wrong with the change itself, whoever it is for. */
function changeRefusal(
  db: SqlConnection,
  authority: Authority,
  member: Pick<MemberRef, 'kind' | 'organizationId'>,
  change: MemberChange,
): Refused['refused'] | null {
  // Only the Owner or an installation Admin makes an organisation's Admin, and never of a machine.
  if (change.role === 'admin' && member.kind === 'service_account') return 'invalid';
  if (change.role === 'admin' && authority !== 'installation') return 'forbidden';
  const ids = (change.workspaces ?? []).map(({ workspaceId }) => workspaceId);
  if (new Set(ids).size !== ids.length) return 'invalid';
  return ids.every((id) => hasWorkspace(db, member.organizationId, id)) ? null : 'not_found';
}
function writeRole(db: SqlConnection, { actor, now }: At, member: MemberRef, role: OrganizationRole | null): void {
  const { kind, principalId, organizationId } = member;
  const before = organizationRoleOf(db, kind, principalId, organizationId);
  if (before === role) return;
  db.prepare(
    'DELETE FROM access_organization_grants WHERE principal_kind=? AND principal_id=? AND organization_id=?',
  ).run(kind, principalId, organizationId);
  if (role !== null)
    db.prepare(
      'INSERT INTO access_organization_grants(principal_kind,principal_id,organization_id,role,granted_at) VALUES(?,?,?,?,?)',
    ).run(kind, principalId, organizationId, role, now);
  const detail = `organization ${organizationId}: ${before ?? 'none'} to ${role ?? 'none'}`;
  audit(db, actor, { action: 'member.role', targetKind: kind, targetId: principalId, workspaceId: null, detail }, now);
}
function write(db: SqlConnection, at: At, member: MemberRef, change: MemberChange): MemberRow {
  if (change.role !== undefined) writeRole(db, at, member, change.role);
  for (const { workspaceId, role } of change.workspaces ?? [])
    if (role === null) dropGrant(db, at, member, workspaceId);
    else writeGrant(db, at, member, workspaceId, role);
  return memberRow(db, member);
}
function memberRow(db: SqlConnection, member: MemberRef): MemberRow {
  const { kind, principalId, organizationId } = member;
  const row =
    kind === 'user'
      ? db.prepare(
          "SELECT 'user' AS principal_kind,id AS principal_id,name,email AS detail,disabled,last_sign_in_at AS seen_at FROM access_users WHERE id=?",
        )
      : db.prepare(
          "SELECT 'service_account' AS principal_kind,id AS principal_id,name,description AS detail,disabled,last_seen_at AS seen_at FROM access_service_accounts WHERE id=?",
        );
  const found = row.get(principalId)!;
  const workspaces = db
    .prepare(
      `SELECT g.workspace_id,w.name,g.role FROM access_grants g JOIN workspaces w ON w.id=g.workspace_id AND w.retired=0
       WHERE g.principal_kind=? AND g.principal_id=? AND w.organization_id=? ORDER BY w.name,w.id LIMIT ${WORKSPACE_ROLES}`,
    )
    .all(kind, principalId, organizationId);
  return {
    ...person(found),
    role: organizationRoleOf(db, kind, principalId, organizationId),
    lastSeenAt: strOrNull(found, 'seen_at'),
    workspaces: workspaces.map((entry) => ({
      workspaceId: str(entry, 'workspace_id'),
      name: str(entry, 'name'),
      role: str(entry, 'role') as WorkspaceRole,
    })),
  };
}

/** Changes someone's roles here. An installation administrator may name anyone; an organisation's Admin only its members. */
export function changeMember(db: SqlConnection, at: At, member: MemberRef, change: MemberChange): MemberRow | Refused {
  const authority = authorityIn(db, at.actor, member.organizationId);
  if (authority === null) return refuse('forbidden');
  if (!activeOrganization(db, member.organizationId)) return refuse('not_found');
  const refused =
    targetRefusal(db, authority, member, member.organizationId) ?? changeRefusal(db, authority, member, change);
  return refused ? refuse(refused) : write(db, at, member, change);
}

/** The one enabled person without an installation role whose last sign-in verified this email. */
function addable(db: SqlConnection, email: string): string | undefined {
  const found = db
    .prepare("SELECT id,role,disabled FROM access_users WHERE email_key=? AND issuer<>'beetle:local' LIMIT 2")
    .all(emailKey(email));
  const only = found.length === 1 ? found[0]! : undefined;
  return only?.role === 'none' && Number(only.disabled) === 0 ? str(only, 'id') : undefined;
}

/**
 * Adds the one person who signed in with this verified email. Nobody, more than one person, a disabled one and an
 * installation administrator are all the same `not_found`, so an organisation's Admin learns no more than that.
 */
export function addMember(
  db: SqlConnection,
  at: At,
  organizationId: string,
  email: string,
  change: MemberChange,
): MemberRow | Refused {
  const authority = authorityIn(db, at.actor, organizationId);
  if (authority === null) return refuse('forbidden');
  if (!activeOrganization(db, organizationId)) return refuse('not_found');
  if (!change.role && !change.workspaces?.some(({ role }) => role !== null)) return refuse('invalid');
  // Before the email is looked up, so what the caller may not give is refused the same way for any address.
  const refused = changeRefusal(db, authority, { kind: 'user', organizationId }, change);
  if (refused) return refuse(refused);
  const principalId = addable(db, email);
  if (principalId === undefined) return refuse('not_found');
  const member: MemberRef = { kind: 'user', principalId, organizationId };
  return belongsTo(db, member, organizationId) ? refuse('conflict') : write(db, at, member, change);
}

/** Takes away every role here: the organisation's and those on its workspaces. */
export function removeMember(db: SqlConnection, at: At, member: MemberRef): typeof done | Refused {
  const { organizationId, kind, principalId } = member;
  const authority = authorityIn(db, at.actor, organizationId);
  if (authority === null) return refuse('forbidden');
  const refused = targetRefusal(db, authority, member, organizationId);
  if (refused) return refuse(refused);
  if (!belongsTo(db, member, organizationId)) return refuse('not_found');
  const { role, workspaces } = memberRow(db, member);
  db.prepare(
    'DELETE FROM access_organization_grants WHERE principal_kind=? AND principal_id=? AND organization_id=?',
  ).run(kind, principalId, organizationId);
  db.prepare(
    `DELETE FROM access_grants WHERE principal_kind=? AND principal_id=?
     AND workspace_id IN (SELECT id FROM workspaces WHERE organization_id=?)`,
  ).run(kind, principalId, organizationId);
  const detail = `organization ${organizationId}: ${role ?? 'none'}, roles on ${workspaces.length} workspaces`;
  const entry = { action: 'member.remove', targetKind: kind, targetId: principalId, workspaceId: null, detail };
  audit(db, at.actor, entry, at.now);
  return done;
}
