import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import type { AccessMe, InstallationRole, OrganizationRole } from '@beetle/contracts/api';
import { readResult, useApi } from './api.js';
import { queryKeys } from './queries.js';
import { useSessionAccess } from './session.js';

export type HeldRole = 'owner' | OrganizationRole;
type Action = 'read' | 'run' | 'write' | 'admin';

/** Decisions 077 and 100: what the signed-in person (or token) may do, read once with the session. */
export interface Access {
  /** False until the first read answered; until then nothing beyond reading is offered. */
  ready: boolean;
  me: AccessMe | null;
  installationRole: InstallationRole;
  isOwner: boolean;
  /** The Owner or an installation Admin: sees and does everything, everywhere. A restored backup counts as owner. */
  isAdmin: boolean;
  /** Owner or installation Admin in a live session: may open the installation's access views and call their API. */
  canManageAccess: boolean;
  /** False only once it is known that nothing is visible: nothing installation-wide is readable then. */
  seesAny: boolean;
  /** The role in effect in one workspace, or null when the workspace is not theirs to see. */
  roleIn(workspaceId: string | undefined): HeldRole | null;
  /** Whether they are the organization's Admin, which the Owner and an installation Admin always are. */
  administers(organizationId: string | undefined): boolean;
  /** Whether they hold at least this role anywhere. */
  holds(least: OrganizationRole): boolean;
  can(action: Action, workspaceId?: string | undefined): boolean;
}

const RANK: Record<HeldRole, number> = { viewer: 0, executor: 1, editor: 2, admin: 3, owner: 4 };
const LEAST: Record<Action, OrganizationRole> = { read: 'viewer', run: 'executor', write: 'editor', admin: 'admin' };
const atLeast = (role: HeldRole | null, least: OrganizationRole): boolean => role !== null && RANK[role] >= RANK[least];
const same = (left: string, right: string | undefined): boolean => left.toLowerCase() === right?.toLowerCase();

// A restored backup has no access API: show it as a read-only owner.
const installationRoleOf = (me: AccessMe | null, readOnly: boolean): InstallationRole =>
  readOnly ? 'owner' : (me?.installationRole ?? 'none');

function build(me: AccessMe | null, readOnly: boolean, ready: boolean): Access {
  const installationRole = installationRoleOf(me, readOnly);
  const everywhere = installationRole === 'none' ? null : installationRole;
  const organizations = me?.organizations ?? [];
  const grants = me?.grants ?? [];
  const roleIn: Access['roleIn'] = (workspaceId) =>
    everywhere ?? grants.find((grant) => same(grant.workspaceId, workspaceId))?.role ?? null;
  const holds: Access['holds'] = (least) =>
    everywhere !== null || [...organizations, ...grants].some((grant) => atLeast(grant.role, least));
  return {
    ready: readOnly || ready,
    me,
    installationRole,
    isOwner: installationRole === 'owner',
    isAdmin: everywhere !== null,
    canManageAccess: everywhere !== null && !readOnly,
    seesAny: !(readOnly || ready) || holds('viewer'),
    roleIn,
    administers: (organizationId) =>
      everywhere !== null ||
      organizations.some((grant) => grant.role === 'admin' && same(grant.organizationId, organizationId)),
    holds,
    can: (action, workspaceId) => (action === 'read' || !readOnly) && atLeast(roleIn(workspaceId), LEAST[action]),
  };
}

const pending = build(null, false, false);
const AccessContext = createContext<Access>(pending);

/** Loads getAccessMe once per session (the session gate remounts App on a new session) and again on focus. */
export function AccessProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const { readOnly } = useSessionAccess();
  const query = useQuery({
    queryKey: queryKeys.accessMe,
    enabled: !readOnly,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }) => readResult(api.getAccessMe({ signal })),
  });
  const me = query.data ?? null;
  const value = useMemo(() => build(me, readOnly, query.isSuccess), [me, readOnly, query.isSuccess]);
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}

export function useAccess(): Access {
  return useContext(AccessContext);
}

function useLocked(action: Action, workspaceId: string | undefined): boolean {
  const access = useAccess();
  const params = useParams();
  return !access.can(action, workspaceId ?? params.workspaceId);
}

/**
 * True when the controls that change a workspace must be disabled: a restored backup, less than Editor, or
 * while access is still being read. Outside a workspace route pass the workspace explicitly.
 */
export function useWriteLocked(workspaceId?: string): boolean {
  return useLocked('write', workspaceId);
}

/** The same for starting, cancelling, retrying and exporting runs, which an Executor may do too. */
export function useRunLocked(workspaceId?: string): boolean {
  return useLocked('run', workspaceId);
}

/**
 * Controls for whoever administers what the route shows: the organization of the address, or the installation on a
 * page outside one.
 */
export function useAdminLocked(): boolean {
  const { readOnly } = useSessionAccess();
  const { isAdmin, administers } = useAccess();
  const { organizationId } = useParams();
  return readOnly || !(organizationId ? administers(organizationId) : isAdmin);
}
