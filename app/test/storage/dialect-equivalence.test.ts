import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  POSTGRES_BASELINE_SCHEMA_VERSION,
  baselineDomains,
  deferredTriggers,
} from '../../src/adapters/outbound/postgres/baseline/index.js';
import { METADATA_SCHEMA_VERSION, initialize } from '../../src/adapters/outbound/sqlite/schema.js';
import { domainSuites } from './postgres-baseline/domains.js';
import { baselineDigest } from './postgres-baseline/psql.js';
import { runSqliteCases } from './postgres-baseline/run-sqlite.js';
import type { SchemaShape } from './postgres-baseline/shape.js';
import { describeSqlite, sqliteTriggers } from './postgres-baseline/shape.js';
import type { Outcome } from './postgres-baseline/trigger-cases.js';
import { expected } from './postgres-baseline/trigger-cases.js';

/**
 * The Postgres baseline against the SQLite chain, for each domain built so far (`domains.ts`). The Postgres side
 * is read from committed snapshots generated against a throwaway container (see
 * app/src/adapters/outbound/postgres/CONTEXT.md), so this file needs no Postgres; the recorded
 * baseline digest fails it until they are regenerated after any baseline change.
 */
const read = <T>(name: string) => JSON.parse(readFileSync(new URL(`./postgres-baseline/${name}`, import.meta.url), 'utf8')) as T;
type Parity = { baselineDigest: string; cases: Record<string, Outcome>; expressions: Record<string, string | null> };
const builtTables = baselineDomains.flatMap((domain) => domain.tables);

describe.each(domainSuites)('Postgres baseline, domain ($name)', (suite) => {
  const schema = read<{ baselineDigest: string; tables: SchemaShape }>(`domain-${suite.name}.shape.json`);
  const parity = read<Parity>(`domain-${suite.name}.trigger-parity.json`);
  const tables = baselineDomains.find((domain) => domain.name === suite.name)!.tables;
  let directory: string;
  let db: DatabaseSync;
  let sqlite: Record<string, Outcome>;
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'beetle-dialect-'));
    db = initialize(join(directory, 'metadata.sqlite'));
    sqlite = runSqliteCases(db, suite.cases, suite.baseRows);
  });
  afterAll(() => {
    db?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('is built at the SQLite schema number', () => {
    expect(POSTGRES_BASELINE_SCHEMA_VERSION).toBe(METADATA_SCHEMA_VERSION);
  });

  it('has snapshots generated from the current baseline', () => {
    expect(schema.baselineDigest).toBe(baselineDigest());
    expect(parity.baselineDigest).toBe(baselineDigest());
    expect(Object.keys(schema.tables).sort()).toEqual([...tables].sort());
  });

  it('defers only triggers that SQLite has on built tables', () => {
    const names = new Set(builtTables.flatMap((table) => sqliteTriggers(db, table).map((t) => t.name)));
    for (const name of Object.keys(deferredTriggers)) expect(names, name).toContain(name);
  });

  it.each(tables)('%s matches the SQLite chain: columns, keys, indexes and triggers', (table) => {
    const shape = describeSqlite(db, [table])[table]!;
    const kept = { ...shape, triggers: shape.triggers.filter((t) => !(t.name in deferredTriggers)) };
    expect(schema.tables[table]).toEqual(kept);
  });

  it('has one trigger result per case on both engines', () => {
    const ids = suite.cases.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(parity.cases).sort()).toEqual([...ids].sort());
  });

  it.each(suite.cases.map((item) => [item.id, item] as const))('trigger case %s', (_id, item) => {
    if (item.postgresOnly) expect(sqlite[item.id]).toBeUndefined();
    else expect(sqlite[item.id]).toEqual(expected(item, 'sqlite'));
    expect(parity.cases[item.id]).toEqual(expected(item, 'postgres'));
  });

  it.each(suite.expressions.map((item) => [item.id, item] as const))('expression %s', (_id, item) => {
    const value = Object.values(db.prepare(`SELECT ${item.sqlite} AS v`).get() ?? {})[0];
    expect(parity.expressions[item.id]).toBe(value === null || value === undefined ? null : String(value));
  });
});

describe('Postgres baseline domains', () => {
  it('place every SQLite table in exactly one domain', () => {
    const directory = mkdtempSync(join(tmpdir(), 'beetle-dialect-'));
    const db = initialize(join(directory, 'metadata.sqlite'));
    try {
      const rows = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
      const sqliteTables = rows.map((item) => String(item.name)).sort();
      expect(new Set(builtTables).size).toBe(builtTables.length);
      expect([...builtTables].sort()).toEqual(sqliteTables);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
