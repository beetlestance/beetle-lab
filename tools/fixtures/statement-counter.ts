import { DatabaseSync, StatementSync } from 'node:sqlite';

/**
 * Test-only statement counter (Postgres track, decision 044 amendment): every
 * StatementSync run/get/all/iterate and DatabaseSync.exec is one round trip to a
 * networked store, BEGIN and COMMIT included. Prepare is not counted: a driver
 * prepares on first use. Installed only for the duration of one measured call.
 */
export interface StatementCount {
  statements: number;
  /** The eight most executed SQL texts (normalised, first 120 characters) and their counts. */
  top: [string, number][];
}

type Method = (this: unknown, ...args: unknown[]) => unknown;
const methods = ['run', 'get', 'all', 'iterate'] as const;

export function countStatements<T>(work: () => T): { value: T; count: StatementCount } {
  const statementProto = StatementSync.prototype as unknown as Record<string, Method>;
  const databaseProto = DatabaseSync.prototype as unknown as Record<string, Method>;
  const originals = new Map<string, Method>(methods.map((name) => [name, statementProto[name]!]));
  const exec = databaseProto.exec!;
  const bySql = new Map<string, number>();
  let statements = 0;
  const note = (sql: unknown) => {
    statements++;
    const key = String(sql ?? '?')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    bySql.set(key, (bySql.get(key) ?? 0) + 1);
  };
  for (const name of methods) {
    const original = originals.get(name)!;
    statementProto[name] = function (this: unknown, ...args: unknown[]) {
      note((this as { sourceSQL?: unknown }).sourceSQL);
      return original.apply(this, args);
    };
  }
  databaseProto.exec = function (this: unknown, sql: unknown) {
    note(sql);
    return exec.call(this, sql);
  };
  try {
    const value = work();
    const top = [...bySql.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    return { value, count: { statements, top } };
  } finally {
    for (const name of methods) statementProto[name] = originals.get(name)!;
    databaseProto.exec = exec;
  }
}
