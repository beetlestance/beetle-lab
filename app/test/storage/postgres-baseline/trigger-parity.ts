/**
 * Regenerates domain-<d>.trigger-parity.json: applies the baseline in a fresh database of a
 * throwaway Postgres container, commits the domain's base rows, runs every trigger case in its own
 * rolled-back block and records each outcome, plus the value of each dialect expression case.
 * Exits 1 when an outcome differs from the case. The domain defaults to `a`.
 *
 *   node --import tsx app/test/storage/postgres-baseline/trigger-parity.ts <container> [domain]
 */
import { writeFileSync } from 'node:fs';
import { quoteText } from '../../../src/adapters/outbound/postgres/dialect.js';
import { guardRowKey } from '../../../src/adapters/outbound/sqlite/guard-state/index.js';
import { domainArgument } from './domains.js';
import { baselineDigest, containerArgument, freshBaseline, psql, serverVersion } from './psql.js';
import type { FixtureRow } from './fixture-b.js';
import type { Outcome, TriggerCase } from './trigger-cases.js';
import { expected } from './trigger-cases.js';

const suite = domainArgument();
const DATABASE = `beetle_p4_parity_${suite.name}`;
const triggerCases = suite.cases;
/** The rows as Postgres runs them: `postgresOnly` rows included, `sqliteOnly` rows left out. */
const postgresRows = (rows: readonly FixtureRow[]) =>
  rows.flatMap((item) => (typeof item === 'string' ? [item] : 'postgresOnly' in item ? [item.postgresOnly] : []));
const baseRows = postgresRows(suite.baseRows);
const ROLLBACK = 'P0099';

function dollar(statement: string): string {
  if (statement.includes('$q$')) throw new Error('Statement contains the dollar-quote tag');
  return `$q$${statement}$q$`;
}

function caseBlock(item: TriggerCase): string {
  const id = quoteText(item.id);
  const setup = postgresRows(item.setup ?? [])
    .map((s) => `   EXECUTE ${dollar(s)};\n`)
    .join('');
  const guards = Object.entries(item.guards ?? {})
    .map(([guard, flag]) => `   PERFORM set_config('beetle.${guard}', ${quoteText(flag)}, true);\n`)
    .join('');
  const rows = Object.entries(item.rows ?? {})
    .map(([guard, key]) => `   PERFORM set_config('beetle.${guard}_row', ${quoteText(guardRowKey(key))}, true);\n`)
    .join('');
  const after = item.after === undefined ? '' : `    EXECUTE ${dollar(item.after)} INTO v;\n`;
  return `DO $case$ DECLARE v text; BEGIN
  BEGIN
${setup}${guards}${rows}   BEGIN
    EXECUTE ${dollar(item.probe)};
${after}    RAISE NOTICE 'parity %', json_build_object('id',${id},'after',v)::text;
   EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'parity %', json_build_object('id',${id},'sqlstate',SQLSTATE,'message',SQLERRM)::text;
   END;
   RAISE EXCEPTION USING ERRCODE='${ROLLBACK}';
  EXCEPTION WHEN SQLSTATE '${ROLLBACK}' THEN NULL;
  END;
END $case$;
`;
}

const CONSTRAINT_CLASS: Record<string, Outcome['outcome']> = {
  '23514': 'check',
  '23505': 'unique',
  '23502': 'not_null',
  '23503': 'foreign_key',
};

interface Notice { id: string; after?: string | null; sqlstate?: string; message?: string }

function outcome(notice: Notice): Outcome {
  if (notice.sqlstate === undefined) {
    return notice.after === null || notice.after === undefined ? { outcome: 'permit' } : { outcome: 'permit', after: notice.after };
  }
  if (notice.sqlstate === '23000') return { outcome: 'abort', message: notice.message ?? '' };
  const kind = CONSTRAINT_CLASS[notice.sqlstate];
  if (kind && kind !== 'permit' && kind !== 'abort') return { outcome: kind };
  return { outcome: 'abort', message: `SQLSTATE ${notice.sqlstate}: ${notice.message ?? ''}` };
}

const container = containerArgument();
freshBaseline(container, DATABASE);
psql(container, DATABASE, `BEGIN;\n${baseRows.join(';\n')};\nCOMMIT;\n`);
const run = psql(container, DATABASE, triggerCases.map(caseBlock).join('\n'));
const results: Record<string, Outcome> = {};
for (const line of run.stderr.split('\n')) {
  const json = /^NOTICE:\s+parity (\{.*\})$/.exec(line)?.[1];
  if (json) {
    const notice = JSON.parse(json) as Notice;
    results[notice.id] = outcome(notice);
  }
}
const values = suite.expressions.map((item) => `(${quoteText(item.id)}, (${item.postgres})::text)`).join(',\n');
const expressions = JSON.parse(psql(container, DATABASE, `SELECT json_object_agg(k, v) FROM (VALUES ${values}) t(k, v);`).stdout) as Record<
  string,
  string | null
>;
const server = serverVersion(container, DATABASE);
psql(container, 'postgres', `DROP DATABASE ${DATABASE};\n`);
const mismatches = triggerCases.filter((item) => JSON.stringify(results[item.id]) !== JSON.stringify(expected(item, 'postgres')));
const target = new URL(`./domain-${suite.name}.trigger-parity.json`, import.meta.url);
writeFileSync(target, `${JSON.stringify({ baselineDigest: baselineDigest(), server, cases: results, expressions }, null, 1)}\n`);
const divergent = triggerCases.filter((item) => item.postgres).length;
const only = triggerCases.filter((item) => item.postgresOnly).length;
console.log(`${triggerCases.length} cases (${only} Postgres only), ${triggerCases.length - mismatches.length} as expected (${divergent} documented divergences), ${mismatches.length} unexpected`);
for (const item of mismatches) console.log(`  ${item.id}: got ${JSON.stringify(results[item.id])}, expected ${JSON.stringify(expected(item, 'postgres'))}`);
if (mismatches.length) process.exitCode = 1;
