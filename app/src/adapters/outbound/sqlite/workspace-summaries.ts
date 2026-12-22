import type { SqlConnection } from './connection.js';
import type { OrganizationWorkspaceSummary } from '@beetle/contracts/api';
import { validateApi, workspaceSummaryLimit } from '@beetle/contracts/api';
import { StorageError } from './protocol.js';

const visiblePage = `SELECT id FROM workspaces INDEXED BY workspaces_visible
  WHERE retired=0 AND organization_id=? ORDER BY id LIMIT ${workspaceSummaryLimit}`;
const historicalPage = `SELECT id FROM workspaces INDEXED BY workspaces_page
  WHERE organization_id=? ORDER BY id LIMIT ${workspaceSummaryLimit}`;

/**
 * One statement for the workspace list's first page (identifier order, 100 rows):
 * every per-workspace figure is an indexed range count, and the running suite is
 * the newest active run (same order as the overview's active list) joined to its suite.
 */
export function workspaceSummariesSql(historical: boolean): string {
  return `WITH page AS (${historical ? historicalPage : visiblePage}),
  summary AS (SELECT page.id AS workspaceId,
    (SELECT COUNT(*) FROM suites INDEXED BY suites_page WHERE organization_id=? AND workspace_id=page.id) AS suites,
    (SELECT COUNT(*) FROM runs INDEXED BY runs_overview_recent WHERE organization_id=? AND workspace_id=page.id
      AND requested_at>=? AND requested_at<?) AS submitted24h,
    (SELECT COUNT(*) FROM runs INDEXED BY runs_history_outcome WHERE organization_id=? AND workspace_id=page.id
      AND outcome='failed' AND requested_at>=? AND requested_at<?) AS failed24h,
    (SELECT COUNT(*) FROM runs INDEXED BY runs_overview_active WHERE organization_id=? AND workspace_id=page.id
      AND state='active') AS active,
    (SELECT id FROM runs INDEXED BY runs_overview_active WHERE organization_id=? AND workspace_id=page.id
      AND state='active' ORDER BY requested_at DESC,id DESC LIMIT 1) AS runId
    FROM page)
  SELECT summary.*,runs.suite_id AS suiteId,suites.name AS suiteName FROM summary
  LEFT JOIN runs ON runs.id=summary.runId
  LEFT JOIN suites ON suites.id=runs.suite_id AND suites.organization_id=runs.organization_id
    AND suites.workspace_id=runs.workspace_id
  ORDER BY summary.workspaceId`;
}

type Row = Omit<OrganizationWorkspaceSummary, 'running'> & {
  runId: string | null;
  suiteId: string | null;
  suiteName: string | null;
};

function running(row: Row): OrganizationWorkspaceSummary['running'] {
  if (row.runId === null) return null;
  // An active run always names a stored suite; anything else is unreadable, not idle.
  if (row.suiteId === null || row.suiteName === null) throw new StorageError('unavailable');
  return { runId: row.runId, suiteId: row.suiteId, suiteName: row.suiteName };
}

/** The placeholders in text order: the page, then each per-workspace count (the adapter binds positionally). */
function summaryValues(query: { organizationId: string; from: string; to: string }): string[] {
  const { organizationId: o, from, to } = query;
  return [o, o, o, from, to, o, from, to, o, o];
}

export function readWorkspaceSummaries(
  db: SqlConnection,
  query: { organizationId: string; from: string; to: string; historical: boolean },
): OrganizationWorkspaceSummary[] {
  const rows = db.prepare(workspaceSummariesSql(query.historical)).all(...summaryValues(query)) as unknown as Row[];
  return rows.map((row) => {
    const summary = validateApi('OrganizationWorkspaceSummary', {
      workspaceId: row.workspaceId,
      suites: row.suites,
      submitted24h: row.submitted24h,
      failed24h: row.failed24h,
      active: row.active,
      running: running(row),
    });
    if (!summary.ok) throw new StorageError('unavailable');
    return summary.value;
  });
}
