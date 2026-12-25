import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { Organization, OrganizationOverview as Snapshot } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Button, buttonClass } from '../../components/Button.js';
import { inProgress, plural } from '../workspace-overview/format.js';
import { tableSettingsNote } from './copy.js';
import { OrganizationEmpty } from './OrganizationEmpty.js';
export { WorkspaceLastRun, WorkspaceNow, WorkspaceRuns24h, WorkspaceSuites } from './WorkspaceCells.js';
import '../workspace-overview/overview.css';
import './organization.css';

/** One scoped GET per visit; WorkspaceList reads the same cached snapshot for its rows. */
export function useOrganizationOverview(organizationId: string) {
  const api = useApi();
  // The overview counts every workspace, so only its Admins may read it.
  const manages = useAccess().administers(organizationId);
  return useQuery({
    queryKey: [...queryKeys.organization(organizationId), 'overview'],
    enabled: manages,
    queryFn: ({ signal }) => readResult(api.getOrganizationOverview({ params: { organizationId }, signal })),
  });
}

/** The workspace table's first page: the same key and read as WorkspaceList, so one request serves both. */
function useWorkspacesFirstPage(organizationId: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.workspacesPage(organizationId),
    queryFn: ({ signal }) =>
      readResult(api.listWorkspaces({ params: { organizationId }, query: { limit: 100 }, signal })),
  });
}

/**
 * Penpot "Organization" (+ Empty, Loading): the hero above the caller's workspace
 * table. With workspaces but no runs at all it is the Empty board instead.
 */
export function OrganizationOverview({ organization, table }: { organization: Organization; table: ReactNode }) {
  const query = useOrganizationOverview(organization.id);
  const first = useWorkspacesFirstPage(organization.id);
  const { administers, ready } = useAccess();
  const snapshot = query.isError ? undefined : query.data;
  const firstPage = first.isError ? undefined : first.data;
  if (!administers(organization.id))
    return ready ? <PlainOrganization organization={organization} table={table} /> : <HeroLoading />;
  if (hasNoRuns(snapshot, firstPage?.items.length))
    return (
      <OrganizationEmpty organization={organization} workspaces={firstPage!.items} more={!!firstPage!.nextCursor} />
    );
  return (
    <>
      {query.isPending ? (
        <HeroLoading />
      ) : (
        <section className="organization-hero" aria-label="Organization overview">
          <p className="overview-eyebrow">Organization</p>
          <h1 className="overview-title">{organization.name}</h1>
          {snapshot ? (
            <p className="overview-lede">{facts(snapshot)}</p>
          ) : (
            <div role="alert" className="organization-unavailable">
              <p className="overview-lede">Organization overview unavailable. Counts are unknown.</p>
              <Button
                size="sm"
                disabled={query.isFetching}
                onClick={() => void query.refetch({ cancelRefetch: false })}
              >
                Refresh organization overview
              </Button>
            </div>
          )}
        </section>
      )}
      {table}
    </>
  );
}

/** Workspaces exist but no run was ever started: the Empty board instead of the hero. */
function hasNoRuns(snapshot: Snapshot | undefined, workspaces: number | undefined): boolean {
  return !!snapshot && snapshot.counts.runs === 0 && !!workspaces;
}

/** Everyone but its Admins sees the organization's workspaces only: its counts cover all of them. */
function PlainOrganization({ organization, table }: { organization: Organization; table: ReactNode }) {
  return (
    <>
      <section className="organization-hero" aria-label="Organization">
        <p className="overview-eyebrow">Organization</p>
        <h1 className="overview-title">{organization.name}</h1>
        <p className="overview-lede">The workspaces you can open in this organization.</p>
      </section>
      {table}
    </>
  );
}

function HeroLoading() {
  return (
    <div role="status" className="skeleton organization-hero" aria-busy="true">
      <span className="sr-only">Loading organization overview…</span>
      <div className="skeleton-bar skeleton-title" aria-hidden="true" />
      <div className="skeleton-bar" style={{ width: 'min(520px, 90%)' }} aria-hidden="true" />
      <div className="skeleton-bar" style={{ width: 'min(364px, 70%)' }} aria-hidden="true" />
    </div>
  );
}

/** "2 workspaces. 1 run in progress, 9 in the last 24 hours, 1 failed." */
function facts(snapshot: Snapshot): string {
  const c = snapshot.counts;
  const running = inProgress(c);
  return (
    `${plural(snapshot.workspaces, 'workspace')}. ` +
    `${running ? plural(running, 'run') : 'No runs'} in progress, ` +
    `${c.submitted24h.toLocaleString()} in the last 24 hours, ${c.failed24h.toLocaleString()} failed.`
  );
}

/** Below the table, as on the board: Organization settings, its note and the caller's extra actions. */
export function OrganizationFooter({ organizationId, children }: { organizationId: string; children?: ReactNode }) {
  return (
    <div className="organization-footer">
      <Link className={buttonClass('secondary')} to={routes.organizationSettings(organizationId)}>
        Organization settings
      </Link>
      <Link className={buttonClass('secondary')} to={routes.organizationEnvironments(organizationId)}>
        Environments
      </Link>
      <Link className={buttonClass('secondary')} to={routes.organizationMembers(organizationId)}>
        Members
      </Link>
      <p className="overview-muted">{tableSettingsNote}</p>
      {children}
    </div>
  );
}
