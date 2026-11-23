import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { Organization, OrganizationOverview as Snapshot } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Status } from '../../components/Badge.js';
import { Button, buttonClass } from '../../components/Button.js';
import { inProgress, plural, runStatus, when } from '../workspace-overview/format.js';
import { tableSettingsNote } from './copy.js';
import { OrganizationEmpty } from './OrganizationEmpty.js';
import '../workspace-overview/overview.css';
import './organization.css';

/** One scoped GET per visit; WorkspaceList reads the same cached snapshot for its rows. */
export function useOrganizationOverview(organizationId: string) {
  const api = useApi();
  return useQuery({
    queryKey: [...queryKeys.organization(organizationId), 'overview'],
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
  const snapshot = query.isError ? undefined : query.data;
  const firstPage = first.isError ? undefined : first.data;
  if (snapshot && snapshot.counts.runs === 0 && firstPage && firstPage.items.length > 0)
    return <OrganizationEmpty organization={organization} workspaces={firstPage.items} more={!!firstPage.nextCursor} />;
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
      <p className="overview-muted">{tableSettingsNote}</p>
      {children}
    </div>
  );
}

/**
 * Per-workspace figures that the organization snapshot can support honestly:
 * runs in progress from its active list and the last run from its 8 recent
 * headers. Anything the snapshot cannot prove is labelled unknown.
 */
export function WorkspaceNow({ snapshot, workspaceId }: { snapshot: Snapshot | undefined; workspaceId: string }) {
  if (!snapshot) return <span className="overview-muted">Unknown</span>;
  const running = snapshot.active.filter((row) => row.workspaceId === workspaceId).length;
  if (running === 0) return <span className="overview-muted">{snapshot.activeHasMore ? 'Unknown' : 'Idle'}</span>;
  if (running === 1 && !snapshot.activeHasMore) return <Status tone="running">Running</Status>;
  return (
    <Status tone="running">
      {snapshot.activeHasMore ? 'At least ' : ''}
      {running.toLocaleString()} running
    </Status>
  );
}

export function WorkspaceLastRun({ snapshot, workspaceId }: { snapshot: Snapshot | undefined; workspaceId: string }) {
  if (!snapshot) return <span className="overview-muted">Unknown</span>;
  const last = snapshot.recent.find((row) => row.workspaceId === workspaceId);
  if (!last)
    return (
      <span className="overview-muted">
        {snapshot.counts.runs <= snapshot.recent.length ? 'Never' : 'Not among the 8 latest'}
      </span>
    );
  const status = runStatus(last.state, last.outcome);
  return (
    <span className="organization-last-run">
      <Status tone={status.tone}>{status.label}</Status>
      <time dateTime={last.requestedAt} className="overview-muted">
        {when(last.requestedAt)}
      </time>
    </span>
  );
}
