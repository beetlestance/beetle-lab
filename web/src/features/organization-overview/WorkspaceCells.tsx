import type { OrganizationOverview as Snapshot } from '@beetle/contracts/api';
import { Status } from '../../components/Badge.js';
import { runStatus, when } from '../workspace-overview/format.js';

type Props = { snapshot: Snapshot | undefined; workspaceId: string };
type Summary = NonNullable<Snapshot['workspaceSummaries']>[number];

/**
 * The snapshot's summary for one workspace. It covers the workspace list's first page
 * (100 by id); a workspace outside it, or a server without summaries, has none.
 */
function summaryFor(snapshot: Snapshot | undefined, workspaceId: string): Summary | undefined {
  const id = workspaceId.toLowerCase();
  return snapshot?.workspaceSummaries?.find((row) => row.workspaceId.toLowerCase() === id);
}

const unknown = <span className="overview-muted">Unknown</span>;

/** Board "Suites". */
export function WorkspaceSuites({ snapshot, workspaceId }: Props) {
  const summary = summaryFor(snapshot, workspaceId);
  return summary ? <>{summary.suites.toLocaleString()}</> : unknown;
}

/** Board "Runs, 24 hours": runs submitted in the snapshot's 24-hour window. */
export function WorkspaceRuns24h({ snapshot, workspaceId }: Props) {
  const summary = summaryFor(snapshot, workspaceId);
  return summary ? <>{summary.submitted24h.toLocaleString()}</> : unknown;
}

/**
 * Board "Right now": the exact active count and the newest active run's suite from the
 * workspace summary. Without one, only what the bounded active list can prove.
 */
export function WorkspaceNow({ snapshot, workspaceId }: Props) {
  if (!snapshot) return unknown;
  const summary = summaryFor(snapshot, workspaceId);
  if (summary) {
    if (!summary.running) return <span className="overview-muted">Idle</span>;
    return (
      <span className="organization-now">
        <Status tone="running">
          {summary.active === 1 ? 'Running' : `${summary.active.toLocaleString()} running`}
        </Status>
        <span className="overview-muted">{summary.running.suiteName}</span>
      </span>
    );
  }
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

/** Board "Last run", from the snapshot's 8 recent headers. */
export function WorkspaceLastRun({ snapshot, workspaceId }: Props) {
  if (!snapshot) return unknown;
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
