import type { SqlConnection, SqlInputValue, SqlOutputValue } from './connection.js';

type Row = Record<string, SqlOutputValue>;
/**
 * One per-attempt read, in two shapes. `one` binds the attempt id and then `params`, exactly
 * as the single-attempt read always did. `many(marks)` binds a whole page of attempt ids,
 * projects `attempt_id` and returns each attempt's rows in the order `one` would. Where `one`
 * filters on more than the attempt id, `matches` applies those terms to a batched row.
 */
export interface AttemptQuery {
  readonly one: string;
  readonly many: (marks: string) => string;
  readonly matches?: (row: Row, params: readonly SqlInputValue[]) => boolean;
}
export interface AttemptReads {
  get(query: AttemptQuery, attemptId: string, ...params: SqlInputValue[]): Row | undefined;
  all(query: AttemptQuery, attemptId: string, ...params: SqlInputValue[]): Row[];
}

export function directAttemptReads(db: SqlConnection): AttemptReads {
  return {
    get: (query, attemptId, ...params) => db.prepare(query.one).get(attemptId, ...params),
    all: (query, attemptId, ...params) => db.prepare(query.one).all(attemptId, ...params),
  };
}

/**
 * A page's reads: each query runs once, on first use, for every attempt of the page. An
 * attempt outside the page reads directly. At most 500 attempts, well inside SQLite's and
 * PostgreSQL's bound-parameter limits.
 */
export function batchedAttemptReads(db: SqlConnection, attemptIds: readonly string[]): AttemptReads {
  const attempts = [...new Set(attemptIds)];
  const direct = directAttemptReads(db);
  const known = new Set(attempts);
  const loaded = new Map<AttemptQuery, Map<string, Row[]>>();
  const load = (query: AttemptQuery): Map<string, Row[]> => {
    let rows = loaded.get(query);
    if (rows) return rows;
    rows = new Map();
    const marks = attempts.map(() => '?').join(',');
    for (const row of db.prepare(query.many(marks)).all(...attempts)) {
      const key = String(row.attempt_id);
      rows.set(key, [...(rows.get(key) ?? []), row]);
    }
    loaded.set(query, rows);
    return rows;
  };
  const rows = (query: AttemptQuery, attemptId: string, params: SqlInputValue[]): Row[] =>
    (load(query).get(attemptId) ?? []).filter((row) => query.matches?.(row, params) ?? true);
  return {
    get: (query, attemptId, ...params) =>
      known.has(attemptId) ? rows(query, attemptId, params)[0] : direct.get(query, attemptId, ...params),
    all: (query, attemptId, ...params) =>
      known.has(attemptId) ? rows(query, attemptId, params) : direct.all(query, attemptId, ...params),
  };
}
