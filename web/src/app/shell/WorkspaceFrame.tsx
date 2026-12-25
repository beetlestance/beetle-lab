import { createContext, Suspense, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import { Outlet, useLocation } from 'react-router-dom';
import type { Workspace } from '@beetle/contracts/api';
import { useAccess } from '../access.js';
import { ApiFailure, readResult, useApi } from '../api.js';
import { Banner } from '../../components/Banner.js';
import { namespaceStaleTime, queryKeys } from '../queries.js';
import { routes } from '../routes.js';
import { workspaceSection } from '../navigation.js';
import { NotFound } from '../../components/NotFound.js';
import { LoadingState } from '../../components/States.js';
import { PageBoundary } from '../PageBoundary.js';
import { PageTransition } from '../../components/NavigationMotion.js';
import { WorkspaceHeading } from './WorkspaceHeading.js';
import { WorkspaceTabs } from './WorkspaceTabs.js';

const FrameWorkspace = createContext<UseQueryResult<Workspace> | null>(null);

/** The workspace read the frame owns; sections render from it instead of reading again. */
export function useFrameWorkspace(): UseQueryResult<Workspace> {
  const query = useContext(FrameWorkspace);
  if (!query) throw new Error('useFrameWorkspace is only available inside the workspace frame');
  return query;
}

function missing(error: unknown): boolean {
  return error instanceof ApiFailure && (error.failure.protocol?.code === 'not_found' || error.failure.status === 404);
}

/**
 * Pages that carry their own h1 (the workspace Overview, a folder, a suite, a run, an
 * input): the frame keeps the same heading there, with the name as a styled paragraph.
 */
function ownsTitle(pathname: string, search: string): boolean {
  const section = workspaceSection(pathname);
  if (section === 'overview') return true;
  if (/\/(suites|runs|inputs)\/[^/]+\/?$/.test(pathname)) return true;
  return section === 'suites' && new URLSearchParams(search).has('folder');
}

/**
 * The persistent workspace frame: one mount per workspace (the route keys it by scope),
 * so switching sections keeps the heading and section tabs still while the section body
 * dissolves. Lazy sections suspend inside the frame, never blanking the header or tabs;
 * navigations are transitions, so the previous section stays until the next is ready.
 * An unknown organization or workspace replaces the frame with not found.
 */
export function WorkspaceFrame({ organizationId, workspaceId }: { organizationId: string; workspaceId: string }) {
  const api = useApi();
  const { pathname, search } = useLocation();
  const organization = useQuery({
    queryKey: queryKeys.organization(organizationId),
    staleTime: namespaceStaleTime,
    queryFn: ({ signal }) => readResult(api.getOrganization({ params: { organizationId }, signal })),
  });
  const workspace = useQuery({
    queryKey: queryKeys.workspace(organizationId, workspaceId),
    staleTime: namespaceStaleTime,
    enabled: organization.data !== undefined,
    queryFn: ({ signal }) => readResult(api.getWorkspace({ params: { organizationId, workspaceId }, signal })),
  });
  if (organization.isError && missing(organization.error))
    return <NotFound kind="organization" back={{ to: routes.organizations, label: 'Back to workspaces' }} />;
  if (workspace.isError && missing(workspace.error))
    return (
      <NotFound
        kind="workspace"
        back={{ to: routes.organizationWorkspaces(organizationId), label: 'Back to workspaces' }}
      />
    );
  const failed = organization.isError ? organization : workspace.isError ? workspace : undefined;
  return (
    <FrameWorkspace.Provider value={workspace}>
      <div className="workspace-page workspace-frame">
        <WorkspaceHeading
          name={workspace.isSuccess ? workspace.data.name : undefined}
          {...(failed ? { retry: () => void failed.refetch() } : {})}
          title={!ownsTitle(pathname, search)}
        />
        <WorkspaceTabs organizationId={organizationId} workspaceId={workspaceId} current={workspaceSection(pathname)} />
        <RoleNotice workspaceId={workspaceId} />
        <PageBoundary resetKey={pathname}>
          <Suspense fallback={<LoadingState label="Loading view…" />}>
            <PageTransition motionKey={pathname}>
              <Outlet />
            </PageTransition>
          </Suspense>
        </PageBoundary>
      </div>
    </FrameWorkspace.Provider>
  );
}

/** What a Viewer or an Executor cannot do: say so once, so disabled buttons are not a mystery. */
function RoleNotice({ workspaceId }: { workspaceId: string }) {
  const { ready, roleIn } = useAccess();
  const role = roleIn(workspaceId);
  if (!ready || (role !== 'viewer' && role !== 'executor')) return null;
  if (role === 'executor')
    return (
      <Banner tone="neutral" title="You can run tests here, not change them">
        An Executor starts, cancels, repeats and exports runs. Ask an Admin of the organization for the Editor role to
        change suites and inputs.
      </Banner>
    );
  return (
    <Banner tone="neutral" title="You have read-only access to this workspace">
      A Viewer can read suites, runs, inputs and results. Ask an Admin of the organization for the Executor role to
      start runs, or Editor to change suites too.
    </Banner>
  );
}
