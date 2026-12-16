import type { Workspace, WorkspaceRetirementPreview } from '@beetle/contracts/api';
import { useQuery } from '@tanstack/react-query';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { formatBytes } from '../run-results/format.js';
import { plural } from '../workspace-overview/format.js';

/** "3 runs (1 pinned, 2 with notes)"; the qualifiers appear only when they apply. */
function runLine(preview: WorkspaceRetirementPreview): string {
  const kept = [
    preview.pinnedRuns ? `${preview.pinnedRuns} pinned` : '',
    preview.notedRuns ? `${plural(preview.notedRuns, 'with a note', 'with notes')}` : '',
  ].filter(Boolean);
  return kept.length ? `${plural(preview.runs, 'run')} (${kept.join(', ')})` : plural(preview.runs, 'run');
}

function Rows({ preview }: { preview: WorkspaceRetirementPreview }) {
  const rows: [string, string][] = [
    ['Runs and their results', runLine(preview)],
    ['Suites', `${plural(preview.suites, 'suite')}, ${plural(preview.revisions, 'saved revision')}`],
    ['Inputs', plural(preview.inputs, 'input')],
    ['Storage freed', formatBytes(preview.reclaimableBytes) ?? '0 B'],
  ];
  return (
    <ul className="deletion-rows">
      {rows.map(([label, value]) => (
        <li key={label}>
          <span>{label}</span>
          <span>{value}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * "What is removed" in the delete and retire workspace dialogs (decision 056): read once when
 * the dialog opens. Pinned runs and runs with notes go too, and the dialog says so plainly.
 */
export function WhatGoes({ workspace }: { workspace: Workspace }) {
  const api = useApi();
  const organizationId = workspace.scope.organizationId;
  const query = useQuery({
    queryKey: [...queryKeys.workspace(organizationId, workspace.id), 'retirement-preview'],
    queryFn: ({ signal }) =>
      readResult(api.getWorkspaceRetirementPreview({ params: { organizationId, workspaceId: workspace.id }, signal })),
  });
  return (
    <section className="deletion-panel" aria-label="What is removed">
      <p className="deletion-panel-head">What is removed</p>
      {query.data ? (
        <Rows preview={query.data} />
      ) : (
        <p>{query.isError ? 'What would be removed could not be read.' : 'Reading what would be removed…'}</p>
      )}
      <p className="deletion-muted">
        Everything in the workspace is removed, pinned runs and runs with notes included. Its storage is freed in the
        background over the next minutes.
      </p>
    </section>
  );
}
