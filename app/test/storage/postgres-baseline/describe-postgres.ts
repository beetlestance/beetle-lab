/**
 * Regenerates domain-<d>.shape.json: applies the baseline in a fresh database of a throwaway
 * Postgres container and writes the normalised shape of that domain's tables (default `a`).
 * It also applies `domainBAfterCSql` on top in a rolled-back transaction, which checks the
 * syntax of that not-yet-applied script.
 *
 *   node --import tsx app/test/storage/postgres-baseline/describe-postgres.ts <container> [domain]
 */
import { writeFileSync } from 'node:fs';
import { baselineDomains, domainBAfterCSql } from '../../../src/adapters/outbound/postgres/baseline/index.js';
import { domainArgument } from './domains.js';
import { baselineDigest, containerArgument, freshBaseline, psql, serverVersion } from './psql.js';
import type { SchemaShape, TableShape } from './shape.js';
import { canonicalDefault, canonicalPredicate, canonicalTable } from './shape.js';

const suite = domainArgument();
const DATABASE = `beetle_p4_describe_${suite.name}`;

/** One JSON document per table from the catalog; constraint-backed indexes are reported as constraints. */
const catalog = `
WITH t AS (SELECT c.oid, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind='r' AND c.relname = ANY($tables$)),
cols AS (SELECT a.attrelid, json_agg(json_build_object('name',a.attname,'type',format_type(a.atttypid,a.atttypmod),
  'notNull',a.attnotnull,'default',pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum) AS j
  FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
  WHERE a.attnum>0 AND NOT a.attisdropped GROUP BY a.attrelid),
keyed AS (SELECT k.conrelid, k.contype, k.condeferred, k.confrelid,
  (SELECT json_agg(a.attname ORDER BY x.ord) FROM unnest(k.conkey) WITH ORDINALITY x(n,ord)
   JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=x.n) AS columns,
  (SELECT json_agg(a.attname ORDER BY x.ord) FROM unnest(k.confkey) WITH ORDINALITY x(n,ord)
   JOIN pg_attribute a ON a.attrelid=k.confrelid AND a.attnum=x.n) AS refs
  FROM pg_constraint k WHERE k.contype IN ('p','u','f')),
idx AS (SELECT i.indrelid, json_agg(json_build_object('name',ic.relname,'unique',i.indisunique,
  'where',pg_get_expr(i.indpred,i.indrelid),
  'columns',(SELECT json_agg(pg_get_indexdef(i.indexrelid,g,true)||CASE WHEN i.indoption[g-1] & 1 = 1 THEN ' DESC' ELSE '' END ORDER BY g)
   FROM generate_series(1,i.indnkeyatts) g)) ORDER BY ic.relname) AS j
  FROM pg_index i JOIN pg_class ic ON ic.oid=i.indexrelid
  WHERE NOT EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conindid=i.indexrelid AND k.contype IN ('p','u'))
  GROUP BY i.indrelid),
trg AS (SELECT g.tgrelid, json_agg(json_build_object('name',g.tgname,
  'timing',CASE WHEN g.tgtype & 2 = 2 THEN 'BEFORE' ELSE 'AFTER' END,
  'event',CASE WHEN g.tgtype & 4 = 4 THEN 'INSERT' WHEN g.tgtype & 8 = 8 THEN 'DELETE' ELSE 'UPDATE' END,
  'columns',coalesce((SELECT json_agg(a.attname) FROM unnest(g.tgattr::int2[]) x(n)
   JOIN pg_attribute a ON a.attrelid=g.tgrelid AND a.attnum=x.n),'[]'::json)) ORDER BY g.tgname) AS j
  FROM pg_trigger g WHERE NOT g.tgisinternal GROUP BY g.tgrelid)
SELECT json_object_agg(t.relname, json_build_object(
 'columns',cols.j,
 'primaryKey',(SELECT columns FROM keyed WHERE conrelid=t.oid AND contype='p'),
 'unique',coalesce((SELECT json_agg(columns) FROM keyed WHERE conrelid=t.oid AND contype='u'),'[]'::json),
 'foreignKeys',coalesce((SELECT json_agg(json_build_object('columns',columns,'table',(SELECT relname FROM pg_class WHERE oid=confrelid),
   'references',refs,'deferred',condeferred)) FROM keyed WHERE conrelid=t.oid AND contype='f'),'[]'::json),
 'indexes',coalesce(idx.j,'[]'::json),
 'triggers',coalesce(trg.j,'[]'::json)))
FROM t JOIN cols ON cols.attrelid=t.oid LEFT JOIN idx ON idx.indrelid=t.oid LEFT JOIN trg ON trg.tgrelid=t.oid;
`;

function normalise(raw: Record<string, TableShape>): SchemaShape {
  const shape: SchemaShape = {};
  for (const name of Object.keys(raw).sort()) {
    const table = raw[name]!;
    shape[name] = canonicalTable({
      ...table,
      columns: table.columns.map((c) => ({ ...c, default: canonicalDefault(c.default) })),
      indexes: table.indexes.map((i) => ({ ...i, where: canonicalPredicate(i.where) })),
    });
  }
  return shape;
}

const container = containerArgument();
const tables = baselineDomains.find((domain) => domain.name === suite.name)!.tables;
freshBaseline(container, DATABASE);
psql(container, DATABASE, `BEGIN;\n${domainBAfterCSql}\nROLLBACK;\n`);
const sql = catalog.replace('$tables$', `ARRAY[${tables.map((t) => `'${t}'`).join(',')}]`);
const raw = JSON.parse(psql(container, DATABASE, sql).stdout) as Record<string, TableShape>;
const snapshot = { baselineDigest: baselineDigest(), server: serverVersion(container, DATABASE), tables: normalise(raw) };
psql(container, 'postgres', `DROP DATABASE ${DATABASE};\n`);
const target = new URL(`./domain-${suite.name}.shape.json`, import.meta.url);
writeFileSync(target, `${JSON.stringify(snapshot, null, 1)}\n`);
console.log(`Wrote ${Object.keys(snapshot.tables).length} tables to ${target.pathname}`);
