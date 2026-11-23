import type { Folder, OverviewRun, Workspace } from '@beetle/contracts/api';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { readResult, useApi } from '../../app/api.js';
import { useWorkspaceSnapshot } from '../../app/overview.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { plural, shortId } from '../workspace-overview/format.js';
import { useSuitesFirstPage } from '../workspace-overview/reads.js';

const runStates: Partial<Record<OverviewRun['state'], string>> = {
  queued: 'Queued',
  dispatching: 'Starting',
  active: 'Running',
  finalizing: 'Finishing',
};

/** The workspace's runs in progress, from its overview; the refusal itself names none. */
export function useRunsInProgress(workspace: Workspace) {
  const organizationId = workspace.scope.organizationId;
  const snapshot = useWorkspaceSnapshot(organizationId, workspace.id);
  const suites = useSuitesFirstPage(organizationId, workspace.id);
  const names = new Map((suites.data?.items ?? []).map((suite) => [suite.id.toLowerCase(), suite.name]));
  const runs = (snapshot.data?.active ?? []).filter((run) => runStates[run.state]);
  return { snapshot, runs, more: snapshot.data?.activeHasMore ?? false, names };
}

/**
 * "Still in progress" on Delete workspace / Blocked and Retire workspace / Refused. Beetle
 * refuses with a bare conflict, so runs come from the overview and unfinished exports and
 * uploads are pointed to rather than listed.
 */
export function WorkspaceWork({
  workspace,
  progress,
}: {
  workspace: Workspace;
  progress: ReturnType<typeof useRunsInProgress>;
}) {
  const organizationId = workspace.scope.organizationId;
  const { snapshot, runs, more, names } = progress;
  return (
    <div className="deletion-blockers">
      <section className="deletion-panel" aria-label="Still in progress">
        <p className="deletion-panel-head">Still in progress</p>
        {snapshot.isPending ? (
          <p className="deletion-muted">Reading runs in progress…</p>
        ) : snapshot.isError ? (
          <p className="deletion-muted">Runs in progress could not be read.</p>
        ) : runs.length ? (
          <ul className="deletion-rows">
            {runs.map((run) => (
              <li key={run.id}>
                <span>
                  {names.get(run.suiteId.toLowerCase()) ?? 'Suite name unavailable'}, run {shortId(run.id)}
                </span>
                <span className={run.state === 'active' ? 'deletion-state-live' : 'deletion-muted'}>
                  {runStates[run.state]}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="deletion-muted">No runs are in progress.</p>
        )}
        {more && <p className="deletion-muted">More runs are in progress than listed here.</p>}
      </section>
      <p className="deletion-note">
        Unfinished <Link to={routes.exports(organizationId, workspace.id)}>exports</Link> and{' '}
        <Link to={routes.inputs(organizationId, workspace.id)}>uploads</Link> also block this; Beetle does not list them
        here. If nothing is unfinished, {workspace.name} changed since this page loaded: close and try again.
      </p>
    </div>
  );
}

function useFolderSummary(folder: Folder) {
  const api = useApi();
  const { organizationId, workspaceId } = folder.scope;
  const params = { organizationId, workspaceId };
  // Same key and read as suites/folders.ts useFolders, so an open Suites page shares it.
  const query = useQuery({
    queryKey: [...queryKeys.folders(organizationId, workspaceId), ''],
    queryFn: ({ signal }) => readResult(api.listFolders({ params, query: { limit: 100 }, signal })),
  });
  const id = folder.id.toLowerCase();
  return { query, summary: query.data?.summaries?.find((item) => item.folderId.toLowerCase() === id) };
}

/** "Inside load-tests" on Delete folder / Not empty: subfolder and suite counts from the folder page. */
export function FolderContents({ folder }: { folder: Folder }) {
  const { query, summary } = useFolderSummary(folder);
  return (
    <div className="deletion-blockers">
      <section className="deletion-panel" aria-label={`Inside ${folder.name}`}>
        <p className="deletion-panel-head">Inside {folder.name}</p>
        {summary ? (
          <ul className="deletion-rows">
            <li>
              <span>Folders</span>
              <span className="deletion-muted">{summary.subfolderCount.toLocaleString()}</span>
            </li>
            <li>
              <span>Suites</span>
              <span className="deletion-muted">{summary.suiteCount.toLocaleString()}</span>
            </li>
          </ul>
        ) : (
          <p className="deletion-muted">
            {query.isPending ? 'Reading what is inside…' : 'What is inside could not be counted here.'}
          </p>
        )}
      </section>
      <p className="deletion-note">
        Input files stored in the folder also keep it, and are not counted here. If it is empty, the folder changed
        since this page loaded: close and try again.
      </p>
    </div>
  );
}

/** "What stays" on Overlay / Delete workspace: the counts the workspace overview reports. */
export function WhatStays({ workspace }: { workspace: Workspace }) {
  const snapshot = useWorkspaceSnapshot(workspace.scope.organizationId, workspace.id);
  const counts = snapshot.data?.counts;
  return (
    <section className="deletion-panel" aria-label="What stays">
      <p className="deletion-panel-head">What stays</p>
      <p>
        {counts
          ? `${plural(counts.suites, 'suite')}, ${plural(counts.runs, 'run')}`
          : snapshot.isError
            ? 'Counts could not be read.'
            : 'Reading counts…'}
      </p>
      <p className="deletion-muted">You can still open its runs from a restored backup in read-only history.</p>
    </section>
  );
}
