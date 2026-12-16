import { readHistorySummaries } from './run-history/index.js';
import { projectRuns } from './run-projection.js';
import type { SqlConnection } from './connection.js';
import { encodeRunListCursor, normalizeRunListQuery, runListPageMatches, runListPosition } from '@beetle/contracts/api';
import type { Run, RunPage } from '@beetle/contracts/api';
import type { RunKey, RunList } from '../../../ports/runs.js';
import { lower } from './input-values.js';
import { normalizedScope } from './suites.js';
import type { Suites } from './suites.js';
import { prepareHistorySearch, historyKeys } from './run-search/index.js';
import { transaction } from './transaction.js';
import { readRunListContexts } from './run-list-context.js';
import { historySelection } from './run-search/selection.js';
import { historyCounts } from './run-search/counts.js';

export class RunReads {
  constructor(
    private readonly db: SqlConnection,
    private readonly suites: Suites,
  ) {}
  get(key: RunKey): Run {
    return projectRuns(this.db, normalizedScope(key.scope), [lower(key.id)])[0]!();
  }
  list(input: RunList): RunPage {
    const { scope: owner, ...page } = input;
    const query = normalizeRunListQuery(page);
    const scope = normalizedScope(owner);
    runListPosition(scope, query);
    if (query.suiteId !== undefined) this.suites.getSuite({ scope, id: query.suiteId });
    const search = { scope, ...query };
    if (query.name !== undefined) {
      this.suites.workspace(scope);
      prepareHistorySearch(this.db, search);
    }
    return transaction(this.db, () => {
      const workspace = this.suites.workspace(scope);
      const selection = historySelection(this.db, search);
      const rows = historyKeys(this.db, search, selection);
      const selected = rows.slice(0, query.limit);
      const last = selected.at(-1);
      const nextCursor =
        rows.length > query.limit && last
          ? encodeRunListCursor({ scope, query, requestedAt: last.requested_at, id: last.id })
          : null;
      const items = projectRuns(
        this.db,
        scope,
        selected.map((row) => row.id),
      ).map((project) => project());
      const result = {
        scope,
        workspaceName: workspace.name,
        ...countProjection(this.db, search, selection),
        items,
        summaries: readHistorySummaries(this.db, scope, items),
        contexts: readRunListContexts(this.db, scope, items),
        nextCursor,
      };
      if (!runListPageMatches(result, scope, query)) throw new Error('Invalid persisted run page');
      return result;
    });
  }
}

function countProjection(db: SqlConnection, input: RunList, selection: ReturnType<typeof historySelection>) {
  if (input.includeCounts !== true) return {};
  if (selection.countsUnavailable) return { countsUnavailable: selection.countsUnavailable };
  return { counts: historyCounts(db, input, selection) };
}
