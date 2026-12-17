/**
 * external-postgres's bound-upgrade cases (../external-stores/bound-upgrade.ts): the source
 * release installed on its own empty database of the profile's server. The binding is the
 * installation named by the marker row of the bound schema: the default schema the source's setup
 * created, or after activation `beetle_<operation>`, the upgrade's verified copy, whose marker
 * must also name that operation (metadata-store.md). The store holds the runs when the bound
 * schema has one `runs` row per run; the source schema's rows are recorded beside them.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Recorder } from '../external-stores/recorder.js';
import { boundUpgradeCases } from '../external-stores/bound-upgrade.js';
import type { BoundCase, Recorded } from '../external-stores/bound-upgrade.js';
import { boundSource, releaseStack } from '../external-stores/source-stack.js';
import type { PostgresServer } from './database.js';
import { databaseStack } from './stack.js';

const DATABASE = 'beetle_bound';
const SOURCE_SCHEMA = 'public';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export async function boundPostgresCases(
  images: readonly string[],
  server: PostgresServer,
  record: Recorder<BoundCase>,
): Promise<void> {
  const stack = await databaseStack(images);
  server.createDatabase(DATABASE);
  const url = server.url(DATABASE);
  stack.use(url);
  const overrides = [join(stack.f.root, 'target.json'), stack.hosts];
  await boundUpgradeCases(
    {
      f: stack.f,
      script: 'external-postgres',
      async openSource() {
        const source = await boundSource('postgres');
        const files = [source.compose, source.stores];
        const variables = { BEETLE_DATABASE_URL: url };
        return { ...(await releaseStack(stack.f, 'source', files, overrides, variables)), version: source.version };
      },
      compose: (...command) => stack.compose('postgres', ...command),
      setup: (...args) => stack.setup('postgres', ...args),
      binding: async (operationId) => binding(server, operationId),
      holds: async (_client, runs, operationId) => holds(server, runs, operationId),
      close: (installation) => stack.close(installation),
    },
    record,
  );
}

/** `beetle_` and the operation's 32 hex digits, as `app/src/bootstrap/metadata-binding.ts` names it. */
export function upgradeSchema(operationId: string): string {
  assert.match(operationId, UUID, 'operation ID');
  return `beetle_${operationId.replaceAll('-', '')}`;
}
/** The bound schema's marker row: its installation, and the operation that created a copy. */
function binding(server: PostgresServer, operationId?: string): string {
  const schema = operationId ? upgradeSchema(operationId) : SOURCE_SCHEMA;
  const rows = server.rows(DATABASE, `SELECT installation_id, operation_id FROM ${schema}.beetle_installation`);
  assert.equal(rows.length, 1, 'the bound schema holds no single marker row');
  const row = rows[0] as { installation_id?: unknown; operation_id?: unknown };
  assert(typeof row.installation_id === 'string', 'the marker names no installation');
  if (operationId) assert.equal(row.operation_id, operationId, 'the copy marker names another operation');
  return row.installation_id;
}
function runRows(server: PostgresServer, schema: string): number {
  const rows = server.rows(DATABASE, `SELECT count(*)::int AS rows FROM ${schema}.runs`);
  const count = (rows[0] as { rows?: unknown } | undefined)?.rows;
  assert(typeof count === 'number' && Number.isSafeInteger(count), 'run row count');
  return count;
}
function holds(server: PostgresServer, runs: readonly Recorded[], operationId?: string): number {
  const bound = runRows(server, operationId ? upgradeSchema(operationId) : SOURCE_SCHEMA);
  assert.equal(bound, runs.length, 'the bound schema does not hold every run');
  if (operationId) {
    // Activation keeps the source schema untouched until the next upgrade: it lacks the new run.
    assert.equal(runRows(server, SOURCE_SCHEMA), runs.length - 1, 'the upgrade wrote the source schema');
  }
  return bound;
}
