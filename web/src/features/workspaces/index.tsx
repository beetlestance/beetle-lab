import { OrganizationOverview } from '../organization-overview/index.js';
import { WorkspaceOverview } from '../workspace-overview/index.js';
import { lazy } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import { ApiFailure, useApi, readResult } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { NotFound } from '../../components/NotFound.js';
import type { NotFoundKind } from '../../components/NotFound.js';
import { QueryState } from '../../components/QueryState.js';
import { LoadingState } from '../../components/States.js';
import { useFrameWorkspace } from '../../app/shell/WorkspaceFrame.js';
import { WorkspaceExports } from '../exports/ExportsTable.js';
import { WorkspaceList } from './WorkspaceList.js';
const Settings = lazy(() => import('../settings/index.js').then((module) => ({ default: module.Settings })));
const WorkspaceInputs = lazy(() =>
  import('../input-screen/index.js').then((module) => ({ default: module.WorkspaceInputs })),
);

const WorkspaceInput = lazy(() =>
  import('../input-screen/index.js').then((module) => ({ default: module.WorkspaceInput })),
);

/** Workspace sections this feature renders inside the workspace frame (Suites and Runs have their own features). */
export type WorkspaceView = 'overview' | 'inputs' | 'exports' | 'settings';

/** A missing scope is not found, never an empty dashboard. */
export function isNotFound(error: unknown): boolean {
  return error instanceof ApiFailure && (error.failure.protocol?.code === 'not_found' || error.failure.status === 404);
}

function ScopeState<T>({
  query,
  kind,
  back,
  loading,
  children,
}: {
  query: UseQueryResult<T>;
  kind: NotFoundKind;
  back: { to: string; label: string };
  loading?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.isError && isNotFound(query.error)) return <NotFound kind={kind} back={back} />;
  return (
    <QueryState query={query} loading={loading}>
      {children}
    </QueryState>
  );
}

/**
 * The organization overview and its workspace directory. Organization departure (the
 * shell's scope retention) cancels and removes the organization's queries; moving
 * between pages of one organization keeps them, so returning shows them at once.
 */
export function OrganizationScope({
  organizationId,
  directory = false,
}: {
  organizationId: string;
  directory?: boolean;
}) {
  const api = useApi();
  const org = useQuery({
    queryKey: queryKeys.organization(organizationId),
    queryFn: ({ signal }) => readResult(api.getOrganization({ params: { organizationId }, signal })),
  });
  return (
    <ScopeState
      query={org}
      kind="organization"
      back={{ to: routes.organizations, label: 'Back to overview' }}
      loading={<LoadingState variant="page" label="Loading organization…" />}
    >
      {(organization) =>
        directory ? (
          <>
            <header className="section-header">
              <div>
                <p className="eyebrow">{organization.name}</p>
                <h1>Workspaces</h1>
              </div>
            </header>
            <WorkspaceList organizationId={organizationId} organizationName={organization.name} />
          </>
        ) : (
          <OrganizationOverview
            key={organizationId}
            organization={organization}
            table={
              <WorkspaceList
                organizationId={organizationId}
                organizationName={organization.name}
                variant="organization"
              />
            }
          />
        )
      }
    </ScopeState>
  );
}

/**
 * One workspace section inside the persistent workspace frame (app/shell/WorkspaceFrame),
 * which owns the heading, the section tabs and the workspace read these render from.
 */
export function WorkspaceSection({
  organizationId,
  workspaceId,
  view,
  inputId,
}: {
  organizationId: string;
  workspaceId: string;
  view: WorkspaceView;
  inputId?: string | undefined;
}) {
  if (view === 'exports') return <WorkspaceExports organizationId={organizationId} workspaceId={workspaceId} />;
  if (view === 'settings') return <Settings scope={{ kind: 'workspace', organizationId, workspaceId }} />;
  return <FramedWorkspace view={view} inputId={inputId} />;
}

function FramedWorkspace({ view, inputId }: { view: 'overview' | 'inputs'; inputId?: string | undefined }) {
  const workspace = useFrameWorkspace();
  return (
    <QueryState query={workspace} loading={<LoadingState variant="page" label="Loading workspace…" />}>
      {(data) =>
        inputId ? (
          <WorkspaceInput workspace={data} inputId={inputId} key={inputId} />
        ) : view === 'inputs' ? (
          <WorkspaceInputs workspace={data} />
        ) : (
          <WorkspaceOverview
            organizationId={data.scope.organizationId}
            workspaceId={data.id}
            workspaceName={data.name}
          />
        )
      }
    </QueryState>
  );
}
