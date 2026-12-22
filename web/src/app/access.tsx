import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import type { AccessMe, AccessRole, InstallationRole } from '@beetle/contracts/api';
import { readResult, useApi } from './api.js';
import { queryKeys } from './queries.js';
import { useSessionAccess } from './session.js';

/** Decision 077: what the signed-in person (or token) may do, read once with the session. */
export interface Access {
  /** False until the first read answered; until then nothing beyond reading is offered. */
  ready: boolean;
  me: AccessMe | null;
  installationRole: InstallationRole;
  isOwner: boolean;
  /** Owner or Admin: sees and does everything, in every workspace. A restored backup counts as owner. */
  isAdmin: boolean;
  /** Owner or Admin in a live session: may open the access management views and call their API. */
  canManageAccess: boolean;
  defaultRole: 'none' | 'viewer';
  /** False only once it is known that no workspace is visible: nothing installation-wide is readable then. */
  seesAny: boolean;
  /** The role this person holds in one workspace, or null when the workspace is not theirs to see. */
  roleIn(workspaceId: string | undefined): 'owner' | 'admin' | AccessRole | null;
  can(action: 'read' | 'write', workspaceId?: string | undefined): boolean;
}

/** Whether any workspace is visible to someone who is not an Owner or Admin. */
function anyWorkspace(me: AccessMe | null): boolean {
  return me !== null && (me.defaultRole === 'viewer' || me.grants.length > 0);
}

const mayWrite = (role: ReturnType<Access['roleIn']>): boolean => role !== null && role !== 'viewer';

// A restored backup has no access API: show it as a read-only owner.
const installationRoleOf = (me: AccessMe | null, readOnly: boolean): InstallationRole =>
  readOnly ? 'owner' : (me?.installationRole ?? 'none');

function build(me: AccessMe | null, readOnly: boolean, ready: boolean): Access {
  const installationRole = installationRoleOf(me, readOnly);
  const isOwner = installationRole === 'owner';
  const isAdmin = isOwner || installationRole === 'admin';
  const defaultRole = me?.defaultRole ?? 'none';
  const roleIn: Access['roleIn'] = (workspaceId) => {
    if (isAdmin) return installationRole === 'owner' ? 'owner' : 'admin';
    const grant = me?.grants.find((entry) => entry.workspaceId.toLowerCase() === workspaceId?.toLowerCase());
    if (grant) return grant.role;
    return defaultRole === 'viewer' ? 'viewer' : null;
  };
  const can: Access['can'] = (action, workspaceId) =>
    action === 'read' ? readOnly || roleIn(workspaceId) !== null : !readOnly && mayWrite(roleIn(workspaceId));
  return {
    ready: readOnly || ready,
    me,
    installationRole,
    isOwner,
    isAdmin,
    canManageAccess: isAdmin && !readOnly,
    defaultRole,
    seesAny: !(readOnly || ready) || isAdmin || anyWorkspace(me),
    roleIn,
    can,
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

/**
 * True when the controls that change a workspace must be disabled: a restored backup, a Viewer, or
 * while access is still being read. Outside a workspace route pass the workspace explicitly.
 */
export function useWriteLocked(workspaceId?: string): boolean {
  const { readOnly } = useSessionAccess();
  const access = useAccess();
  const params = useParams();
  return readOnly || !access.can('write', workspaceId ?? params.workspaceId);
}

/** Admin-only controls: Settings edits, organization and workspace management, set-aside clearing. */
export function useAdminLocked(): boolean {
  const { readOnly } = useSessionAccess();
  return readOnly || !useAccess().isAdmin;
}
