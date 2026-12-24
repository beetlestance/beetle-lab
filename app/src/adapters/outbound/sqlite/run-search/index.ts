import { captureHistoryKey } from './rows.js';
import type { HistoryKey, PrefixKey } from './rows.js';
export type { HistoryKey } from './rows.js';
import type { SqlConnection } from '../connection.js';
import { compareRunListPosition, normalizeRunListQuery, runListPosition } from '@beetle/contracts/api';
import type { RunList } from '../../../../ports/runs.js';
import { runListStatement } from '../run-list-query.js';
import { prepareNameSearch } from './backfill.js';
import { workspaceNameMatches } from './names.js';
import { historySelection, inHistoryContext } from './selection.js';
import { readArms } from './batch.js';
export function prepareHistorySearch(db: SqlConnection, input: RunList): void {
  if (input.name !== undefined && !workspaceNameMatches(db, input.scope, input.name))
    prepareNameSearch(db, input.scope);
}
/** Scalar selection only; caller owns one read transaction and bounded Run projection. */
export function historyKeys(db: SqlConnection, input: RunList, selection = historySelection(db, input)): HistoryKey[] {
  const query = normalizeRunListQuery(inputPage(input));
  const position = runListPosition(input.scope, query);
  const rows = input.pinned === true ? selection.pinned : selection.prefix;
  if (rows !== undefined)
    return top(
      rows.filter((row) => inHistoryContext(row, input, selection) && accepts(row, query, position)),
      query,
    );
  if (selection.suites === null) return suiteKeys(db, input);
  const suites = selection.suites.filter((id) => query.suiteId === undefined || id === query.suiteId);
  const notes = selection.notes.filter((row) => accepts(row, query, position));
  // The top limit+1 of the union equals merging each suite's own top limit+1.
  return top([...notes, ...suiteKeysOf(db, input, suites)], query);
}
/** A run matching both its suite path and its note appears once. */
function top(keys: readonly HistoryKey[], query: ReturnType<typeof normalizeRunListQuery>): HistoryKey[] {
  const unique = new Map(keys.map((key) => [key.id, { id: key.id, requested_at: key.requested_at }]));
  return [...unique.values()].sort((a, b) => orderKeys(a, b, query.order)).slice(0, query.limit + 1);
}
function inputPage(input: RunList) {
  const page = { ...input } as Partial<RunList>;
  delete page.scope;
  return page as Omit<RunList, 'scope'>;
}
function orderKeys(a: HistoryKey, b: HistoryKey, order: 'newest' | 'oldest'): number {
  const comparison = compareRunListPosition(
    { id: a.id, requestedAt: a.requested_at },
    { id: b.id, requestedAt: b.requested_at },
  );
  return order === 'newest' ? -comparison : comparison;
}
function suiteKeys(db: SqlConnection, input: RunList): HistoryKey[] {
  const statement = runListStatement(input);
  return db
    .prepare(statement.sql)
    .all(...statement.values)
    .map(captureHistoryKey);
}
/** Each selected suite's own indexed limit+1 keys, read as one compound statement. */
function suiteKeysOf(db: SqlConnection, input: RunList, suiteIds: readonly string[]): HistoryKey[] {
  return readArms(
    db,
    suiteIds.map((id) => runListStatement(input, id)),
  )
    .flat()
    .map(captureHistoryKey);
}
/** The list's own exact filters, asked of a row the name or prefix search found. */
function filtered(row: PrefixKey, query: ReturnType<typeof normalizeRunListQuery>): boolean {
  const filters: readonly [string | undefined, string | null][] = [
    [query.suiteId, row.suite_id.toLowerCase()],
    [query.environmentId, row.environment_id?.toLowerCase() ?? null],
    [query.state, row.state],
    [query.outcome, row.outcome],
  ];
  return filters.every(([wanted, held]) => wanted === undefined || wanted === held);
}
function accepts(
  row: PrefixKey,
  query: ReturnType<typeof normalizeRunListQuery>,
  position: ReturnType<typeof runListPosition>,
): boolean {
  if (!filtered(row, query)) return false;
  if (position === null) return true;
  const comparison = compareRunListPosition({ requestedAt: row.requested_at, id: row.id }, position);
  return query.order === 'newest' ? comparison < 0 : comparison > 0;
}
export { prepareNameSearch } from './backfill.js';
export { matchingSuiteNames } from './names.js';
