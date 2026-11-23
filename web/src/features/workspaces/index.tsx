import { OrganizationOverview } from '../organization-overview/index.js';
import { WorkspaceOverview } from '../workspace-overview/index.js';
import { lazy, useEffect } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import { ApiFailure, useApi, readResult } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { NotFound } from '../../components/NotFound.js';
import type { NotFoundKind } from '../../components/NotFound.js';
import { QueryState } from '../../components/QueryState.js';
import { LoadingState } from '../../components/States.js';
import { WorkspaceHeading } from '../../app/shell/WorkspaceHeading.js';
import { WorkspaceTabs } from '../../app/shell/WorkspaceTabs.js';
import { WorkspaceExports } from '../exports/ExportsTable.js';
import { WorkspaceList } from './WorkspaceList.js';
const Settings = lazy(() => import('../settings/index.js').then((module) => ({ default: module.Settings })));
const WorkspaceInputs = lazy(() =>
  import('../input-screen/index.js').then((module) => ({ default: module.WorkspaceInputs })),
);

const WorkspaceInput = lazy(() =>
  import('../input-screen/index.js').then((module) => ({ default: module.WorkspaceInput })),
);

/** Overview is the header's Overview page and has no section tabs; the others are workspace sections. */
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

export function OrganizationScope({
  organizationId,
  workspaceId,
  view,
  inputId,
  directory = false,
}: {
  organizationId: string;
  workspaceId?: string | undefined;
  directory?: boolean;
  view?: WorkspaceView | undefined;
  inputId?: string | undefined;
}) {
  const api = useApi();
  const client = useQueryClient();
  const key = queryKeys.organization(organizationId);
  const org = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => readResult(api.getOrganization({ params: { organizationId }, signal })),
  });
  useEffect(
    () => () => {
      void client.cancelQueries({ queryKey: queryKeys.organization(organizationId) });
      client.removeQueries({ queryKey: queryKeys.organization(organizationId) });
    },
    [client, organizationId],
  );
  return (
    <ScopeState
      query={org}
      kind="organization"
      back={{ to: routes.organizations, label: 'Back to overview' }}
      loading={<LoadingState variant="page" label="Loading organization…" />}
    >
      {(organization) =>
        workspaceId ? (
          <WorkspaceScope
            key={workspaceId}
            organizationId={organizationId}
            workspaceId={workspaceId}
            inputId={inputId}
            {...(view ? { view } : {})}
          />
        ) : directory ? (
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
function WorkspaceScope({
  organizationId,
  workspaceId,
  view,
  inputId,
}: {
  organizationId: string;
  workspaceId: string;
  view?: WorkspaceView | undefined;
  inputId?: string | undefined;
}) {
  const api = useApi();
  const client = useQueryClient();
  const workspace = useQuery({
    queryKey: queryKeys.workspace(organizationId, workspaceId),
    queryFn: ({ signal }) => readResult(api.getWorkspace({ params: { organizationId, workspaceId }, signal })),
  });
  useEffect(
    () => () => {
      void client.cancelQueries({ queryKey: queryKeys.workspace(organizationId, workspaceId) });
      client.removeQueries({ queryKey: queryKeys.workspace(organizationId, workspaceId) });
    },
    [client, organizationId, workspaceId],
  );
  return (
    <ScopeState
      query={workspace}
      kind="workspace"
      back={{ to: routes.organizationWorkspaces(organizationId), label: 'Back to workspaces' }}
      loading={<LoadingState variant="page" label="Loading workspace…" />}
    >
      {(data) =>
        inputId ? (
          <WorkspaceInput workspace={data} inputId={inputId} key={inputId} />
        ) : view === 'overview' || view === undefined ? (
          <WorkspaceOverview organizationId={organizationId} workspaceId={workspaceId} workspaceName={data.name} />
        ) : (
          <div className="workspace-page">
            <WorkspaceHeading name={data.name} />
            <WorkspaceTabs organizationId={organizationId} workspaceId={workspaceId} current={view} />
            {view === 'exports' ? (
              <WorkspaceExports organizationId={organizationId} workspaceId={workspaceId} />
            ) : view === 'inputs' ? (
              <WorkspaceInputs workspace={data} />
            ) : (
              <Settings scope={{ kind: 'workspace', organizationId, workspaceId }} />
            )}
          </div>
        )
      }
    </ScopeState>
  );
}
