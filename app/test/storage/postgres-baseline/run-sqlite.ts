import type { DatabaseSync } from 'node:sqlite';
import type { GuardName } from '../../../src/adapters/outbound/sqlite/guard-state/index.js';
import { guardState } from '../../../src/adapters/outbound/sqlite/guard-state/index.js';
import { baseRows } from './fixture.js';
import type { FixtureRow } from './fixture-b.js';
import type { Outcome, TriggerCase } from './trigger-cases.js';

/** SQLite extended result codes, as `node:sqlite` reports them in `errcode`. */
const CONSTRAINT_CLASS: Record<number, Outcome['outcome']> = {
  275: 'check',
  1555: 'unique',
  2067: 'unique',
  1299: 'not_null',
  787: 'foreign_key',
};

function classify(error: unknown): Outcome {
  const errcode = (error as { errcode?: unknown }).errcode;
  if (errcode === 1811) return { outcome: 'abort', message: (error as Error).message };
  const kind = typeof errcode === 'number' ? CONSTRAINT_CLASS[errcode] : undefined;
  if (kind && kind !== 'permit' && kind !== 'abort') return { outcome: kind };
  throw error;
}

function probe(db: DatabaseSync, item: TriggerCase): Outcome {
  try {
    db.exec(item.probe);
  } catch (error) {
    return classify(error);
  }
  if (item.after === undefined) return { outcome: 'permit' };
  const row = db.prepare(item.after).get();
  return { outcome: 'permit', after: String(Object.values(row ?? {})[0]) };
}

/** The rows as SQLite runs them: `sqliteOnly` rows included, `postgresOnly` rows left out. */
export function sqliteRows(rows: readonly FixtureRow[]): string[] {
  return rows.flatMap((item) => (typeof item === 'string' ? [item] : 'sqliteOnly' in item ? [item.sqliteOnly] : []));
}

/** Runs each case but the `postgresOnly` ones in its own rolled-back transaction on a migrated database holding `rows`. */
export function runSqliteCases(
  db: DatabaseSync,
  cases: readonly TriggerCase[],
  rows: readonly FixtureRow[] = baseRows,
): Record<string, Outcome> {
  db.exec(`BEGIN; ${sqliteRows(rows).join(';\n')}; COMMIT;`);
  const guards = guardState(db);
  const results: Record<string, Outcome> = {};
  for (const item of cases.filter((entry) => !entry.postgresOnly)) {
    const raised = Object.entries(item.guards ?? {}) as [GuardName, string][];
    db.exec('BEGIN');
    try {
      for (const statement of sqliteRows(item.setup ?? [])) db.exec(statement);
      for (const [guard, flag] of raised) guards.raise(guard, flag, item.rows?.[guard]);
      results[item.id] = probe(db, item);
    } finally {
      for (const [guard] of raised) guards.clear(guard);
      db.exec('ROLLBACK');
    }
  }
  return results;
}
