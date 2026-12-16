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
import { expressionCases } from './postgres-baseline/expression-cases.js';
import { baselineDigest } from './postgres-baseline/psql.js';
import { runSqliteCases } from './postgres-baseline/run-sqlite.js';
import type { SchemaShape } from './postgres-baseline/shape.js';
import { describeSqlite, sqliteTriggers } from './postgres-baseline/shape.js';
import type { Outcome } from './postgres-baseline/trigger-cases.js';
import { expected, triggerCases } from './postgres-baseline/trigger-cases.js';

/**
 * The Postgres baseline against the SQLite chain, for the domains built so far. The Postgres side
 * is read from committed snapshots generated against a throwaway container (see
 * app/src/adapters/outbound/postgres/CONTEXT.md), so this file needs no Postgres; the recorded
 * baseline digest fails it until they are regenerated after any baseline change.
 */
const read = <T>(name: string) => JSON.parse(readFileSync(new URL(`./postgres-baseline/${name}`, import.meta.url), 'utf8')) as T;
const schema = read<{ baselineDigest: string; tables: SchemaShape }>('domain-a.shape.json');
const parity = read<{ baselineDigest: string; cases: Record<string, Outcome>; expressions: Record<string, string | null> }>(
  'domain-a.trigger-parity.json',
);
const tables = baselineDomains.find((domain) => domain.name === 'a')!.tables;

let directory: string;
let db: DatabaseSync;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'beetle-dialect-'));
  db = initialize(join(directory, 'metadata.sqlite'));
});
afterAll(() => {
  db?.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('Postgres baseline, domain (a)', () => {
  it('is built at the SQLite schema number', () => {
    expect(POSTGRES_BASELINE_SCHEMA_VERSION).toBe(METADATA_SCHEMA_VERSION);
  });

  it('has snapshots generated from the current baseline', () => {
    expect(schema.baselineDigest).toBe(baselineDigest());
    expect(parity.baselineDigest).toBe(baselineDigest());
    expect(Object.keys(schema.tables).sort()).toEqual([...tables].sort());
  });

  it('defers only triggers that SQLite has on these tables', () => {
    const names = new Set(tables.flatMap((table) => sqliteTriggers(db, table).map((t) => t.name)));
    for (const name of Object.keys(deferredTriggers)) expect(names, name).toContain(name);
  });

  it.each(tables)('%s matches the SQLite chain: columns, keys, indexes and triggers', (table) => {
    const sqlite = describeSqlite(db, [table])[table]!;
    const kept = { ...sqlite, triggers: sqlite.triggers.filter((t) => !(t.name in deferredTriggers)) };
    expect(schema.tables[table]).toEqual(kept);
  });
});

describe('trigger parity, domain (a)', () => {
  let sqlite: Record<string, Outcome>;
  beforeAll(() => {
    sqlite = runSqliteCases(db, triggerCases);
  });

  it('has one result per case on both engines', () => {
    const ids = triggerCases.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(parity.cases).sort()).toEqual([...ids].sort());
  });

  it.each(triggerCases.map((item) => [item.id, item] as const))('%s', (_id, item) => {
    expect(sqlite[item.id]).toEqual(expected(item, 'sqlite'));
    expect(parity.cases[item.id]).toEqual(expected(item, 'postgres'));
  });
});

describe('dialect expressions', () => {
  it.each(expressionCases.map((item) => [item.id, item] as const))('%s', (_id, item) => {
    const value = Object.values(db.prepare(`SELECT ${item.sqlite} AS v`).get() ?? {})[0];
    expect(parity.expressions[item.id]).toBe(value === null || value === undefined ? null : String(value));
  });
});
