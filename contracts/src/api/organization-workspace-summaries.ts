import type { OrganizationOverview, OrganizationWorkspaceSummary } from './generated/types.js';
/** Same page size as the workspace list, so one summary page covers one list page. */
export const workspaceSummaryLimit = 100;
type Totals = Pick<OrganizationWorkspaceSummary, 'suites' | 'submitted24h' | 'failed24h' | 'active'>;
const totalKeys = ['suites', 'submitted24h', 'failed24h', 'active'] as const;

function rowValid(row: OrganizationWorkspaceSummary): boolean {
  return row.failed24h <= row.submitted24h && (row.active === 0) === (row.running === null);
}

/** The first visible workspaces in list order (identifier ascending), no gaps and no duplicates. */
function ordered(rows: readonly OrganizationWorkspaceSummary[]): boolean {
  return rows.every((row, index) => {
    const previous = rows[index - 1];
    return rowValid(row) && (!previous || previous.workspaceId.toLowerCase() < row.workspaceId.toLowerCase());
  });
}

function totals(rows: readonly OrganizationWorkspaceSummary[]): Totals | null {
  const sum: Totals = { suites: 0, submitted24h: 0, failed24h: 0, active: 0 };
  for (const row of rows) for (const key of totalKeys) sum[key] += row[key];
  return totalKeys.every((key) => Number.isSafeInteger(sum[key])) ? sum : null;
}

/** Totals never exceed the organization counts, and equal them when every workspace is covered. */
function totalsMatch(value: OrganizationOverview, rows: readonly OrganizationWorkspaceSummary[]): boolean {
  const sum = totals(rows);
  if (!sum) return false;
  const complete = rows.length === value.workspaces;
  return totalKeys.every((key) => (complete ? sum[key] === value.counts[key] : sum[key] <= value.counts[key]));
}

type ActiveRun = OrganizationOverview['active'][number];

/** One listed active run against its workspace's summary; `count` is its 1-based position for that workspace. */
function runMatches(row: OrganizationWorkspaceSummary, run: ActiveRun, count: number): boolean {
  if (count > row.active) return false;
  if (count > 1) return true;
  return (
    row.running?.runId.toLowerCase() === run.id.toLowerCase() &&
    row.running.suiteId.toLowerCase() === run.suiteId.toLowerCase()
  );
}

/**
 * The active list is the organization's newest active runs, so the first one for a
 * covered workspace is that workspace's newest active run and names its running suite.
 */
function activeMatches(value: OrganizationOverview, rows: readonly OrganizationWorkspaceSummary[]): boolean {
  const byWorkspace = new Map(rows.map((row) => [row.workspaceId.toLowerCase(), row]));
  const complete = rows.length === value.workspaces;
  const listed = new Map<string, number>();
  for (const run of value.active) {
    const workspaceId = run.workspaceId.toLowerCase();
    const row = byWorkspace.get(workspaceId);
    const count = (listed.get(workspaceId) ?? 0) + 1;
    listed.set(workspaceId, count);
    if (row ? !runMatches(row, run, count) : complete) return false;
  }
  return value.activeHasMore || rows.every((row) => row.active === (listed.get(row.workspaceId.toLowerCase()) ?? 0));
}

/** After schema validation: absent summaries are allowed (older servers); present ones must be exact. */
export function workspaceSummariesMatch(value: OrganizationOverview): boolean {
  const rows = value.workspaceSummaries;
  if (rows === undefined) return true;
  return (
    rows.length === Math.min(workspaceSummaryLimit, value.workspaces) &&
    ordered(rows) &&
    totalsMatch(value, rows) &&
    activeMatches(value, rows)
  );
}
