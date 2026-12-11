import type { RunHistoryCounts } from '@beetle/contracts/api';
import { Link } from 'react-router-dom';
import { routes } from '../../app/routes.js';
import type { RunScope } from './types.js';

/**
 * The run history's own lines under the workspace frame, which owns the eyebrow, the
 * workspace name (h1) and the section tabs. Counts belong to this history read.
 */
export function HistoryHeader({
  scope,
  counts,
  countsUnavailable,
  suiteId,
  suiteName,
}: {
  scope: RunScope;
  counts: RunHistoryCounts | undefined;
  countsUnavailable: 'search_too_broad' | undefined;
  suiteId: string | undefined;
  suiteName: string | undefined;
}) {
  return (
    <header className="history-header">
      <span className="sr-only">Run history</span>
      {countsUnavailable && (
        <p className="history-lede">
          Exact totals are unavailable for this broad search. Narrow the search to see counts.
        </p>
      )}
      {counts && counts.all > 0 && (
        <p className="history-lede">
          {counts.all.toLocaleString('en-US')} {counts.all === 1 ? 'run' : 'runs'}. Tick finished runs to compare them;
          the first one you tick is the baseline.
        </p>
      )}
      {suiteId && (
        <p className="history-lede">
          History for {suiteName ?? <span className="number">suite {suiteId.slice(0, 8)}</span>}.{' '}
          <Link to={routes.runs(scope.organizationId, scope.workspaceId)}>Every suite</Link>
        </p>
      )}
    </header>
  );
}
