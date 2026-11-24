import type { Folder, NamespaceBlockers, Workspace } from '@beetle/contracts/api';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useWorkspaceSnapshot } from '../../app/overview.js';
import { routes } from '../../app/routes.js';
import { plural, shortId } from '../workspace-overview/format.js';

type Runs = NonNullable<NamespaceBlockers['runs']>;
type Exports = NonNullable<NamespaceBlockers['exports']>;
type Uploads = NonNullable<NamespaceBlockers['uploads']>;

const runStates: Record<Runs['items'][number]['state'], string> = {
  queued: 'Queued',
  dispatching: 'Starting',
  active: 'Running',
  finalizing: 'Finishing',
  finished: 'Settling',
  cancelled: 'Settling',
  errored: 'Settling',
};
const exportStates: Record<Exports['items'][number]['state'], string> = {
  queued: 'Queued',
  dispatching: 'Starting',
  generating: 'Generating',
  publishing: 'Publishing',
  ready: 'Settling',
  failed: 'Settling',
  cancelled: 'Settling',
  unknown: 'Unknown',
};
const uploadStates: Record<Uploads['items'][number]['state'], string> = {
  staging: 'Uploading',
  publishing: 'Checking',
  deleting: 'Deleting',
};

/** One kind of blocker: its sampled rows and how many more the exact total leaves out. */
function Panel({
  label,
  total,
  shown,
  children,
}: {
  label: string;
  total: number;
  shown: number;
  children: ReactNode;
}) {
  return (
    <section className="deletion-panel" aria-label={label}>
      <p className="deletion-panel-head">
        {label} <span className="deletion-muted">{total.toLocaleString()}</span>
      </p>
      <ul className="deletion-rows">{children}</ul>
      {total > shown && <p className="deletion-muted">{plural(total - shown, 'more', 'more')} not listed here.</p>}
    </section>
  );
}

function Row({ label, state, live = false }: { label: ReactNode; state: string; live?: boolean }) {
  return (
    <li>
      <span>{label}</span>
      <span className={live ? 'deletion-state-live' : 'deletion-muted'}>{state}</span>
    </li>
  );
}

function RunsPanel({ workspace, runs }: { workspace: Workspace; runs: Runs | undefined }) {
  if (!runs?.total) return null;
  return (
    <Panel label="Runs in progress" total={runs.total} shown={runs.items.length}>
      {runs.items.map((run) => (
        <Row
          key={run.id}
          live={run.state === 'active'}
          state={runStates[run.state]}
          label={
            <Link to={routes.run(workspace.scope.organizationId, workspace.id, run.id)}>
              {run.suiteName ?? 'Suite name unavailable'}, run {shortId(run.id)}
            </Link>
          }
        />
      ))}
    </Panel>
  );
}

function ExportsPanel({ exports }: { exports: Exports | undefined }) {
  if (!exports?.total) return null;
  return (
    <Panel label="Exports in progress" total={exports.total} shown={exports.items.length}>
      {exports.items.map((item) => (
        <Row
          key={item.id}
          state={exportStates[item.state]}
          label={`${item.suiteName ?? 'Suite name unavailable'}, export ${shortId(item.id)}`}
        />
      ))}
    </Panel>
  );
}

function UploadsPanel({ workspace, uploads }: { workspace: Workspace; uploads: Uploads | undefined }) {
  if (!uploads?.total) return null;
  return (
    <Panel label="Unfinished uploads" total={uploads.total} shown={uploads.items.length}>
      {uploads.items.map((item) => (
        <Row
          key={item.id}
          state={uploadStates[item.state]}
          label={
            <Link to={routes.inputDetail(workspace.scope.organizationId, workspace.id, item.id)}>{item.name}</Link>
          }
        />
      ))}
    </Panel>
  );
}

function WorkNote({ workspace, none }: { workspace: Workspace; none: boolean }) {
  const organizationId = workspace.scope.organizationId;
  if (none)
    return (
      <p className="deletion-note">The work that blocked this finished after Beetle refused. Close and try again.</p>
    );
  return (
    <p className="deletion-note">
      Runs settle after they stop; exports and uploads finish or can be deleted from{' '}
      <Link to={routes.exports(organizationId, workspace.id)}>Exports</Link> and{' '}
      <Link to={routes.inputs(organizationId, workspace.id)}>Inputs</Link>.
    </p>
  );
}

/**
 * "Still in progress" on Delete workspace / Blocked and Retire workspace / Refused: the
 * runs, exports and uploads Beetle's `unfinished` refusal names (counts plus a short sample).
 */
export function WorkspaceWork({ workspace, blockers }: { workspace: Workspace; blockers: NamespaceBlockers }) {
  const { runs, exports, uploads } = blockers;
  const none = [runs, exports, uploads].every((kind) => !kind?.total);
  return (
    <div className="deletion-blockers">
      <RunsPanel workspace={workspace} runs={runs} />
      <ExportsPanel exports={exports} />
      <UploadsPanel workspace={workspace} uploads={uploads} />
      <WorkNote workspace={workspace} none={none} />
    </div>
  );
}

/** "Inside load-tests" on Delete folder / Not empty: the direct contents Beetle's `not_empty` refusal counts. */
export function FolderContents({ folder, blockers }: { folder: Folder; blockers: NamespaceBlockers }) {
  const contents = blockers.contents;
  if (!contents) return null;
  const rows = [
    ['Folders', contents.folders],
    ['Suites', contents.suites],
    ['Input files', contents.inputs],
  ] as const;
  return (
    <div className="deletion-blockers">
      <section className="deletion-panel" aria-label={`Inside ${folder.name}`}>
        <p className="deletion-panel-head">Inside {folder.name}</p>
        <ul className="deletion-rows">
          {rows.map(([label, count]) => (
            <li key={label}>
              <span>{label}</span>
              <span className="deletion-muted">{count.toLocaleString()}</span>
            </li>
          ))}
        </ul>
      </section>
      <p className="deletion-note">
        Input files include deleted ones, which keep a record in their folder. If every count is zero, the folder
        changed since Beetle refused: close and try again.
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
