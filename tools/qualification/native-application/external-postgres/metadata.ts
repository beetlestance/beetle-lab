/**
 * `repeated-memory-postgres` (plan P7): one Compose installation whose backend keeps its metadata
 * in the profile's own PostgreSQL container from setup on, through the stores overlay, as an
 * operator runs it. The returned fixture's `compose` passes `BEETLE_DATABASE_URL` on every call,
 * and the offline custody checks read the backend's rows from PostgreSQL (the agent's journal
 * stays SQLite) in the shapes the SQLite readers return.
 */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Fixture } from '../compose/fixture.js';
import { composeProcesses } from '../compose/process.js';
import { DATABASE_HOST, PostgresServer } from './database.js';

const DATABASE = 'beetle';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const literal = (id: string) => {
  assert.match(id, uuid);
  return `'${id}'`;
};

export interface PostgresMetadata {
  readonly f: Fixture;
  readonly server: PostgresServer;
  /** copy-release/offline.ts `programs.backend`, per attempt in the order given. */
  releases(attempts: readonly string[]): unknown[];
  /** resources/lifecycle/observations.ts `ledger`'s `{rows, allocations}`. */
  ledger(attemptId: string): unknown;
}

export async function postgresMetadata(f: Fixture): Promise<PostgresMetadata> {
  const server = await PostgresServer.create(f.docker);
  await server.start();
  server.createDatabase(DATABASE);
  const hosts = join(f.root, 'stores-host.json');
  const extra = { extra_hosts: [`${DATABASE_HOST}:host-gateway`] };
  await writeFile(hosts, JSON.stringify({ services: { setup: extra, backend: extra } }), { mode: 0o600 });
  const args = [
    ...['compose', '--project-name', f.project, '--env-file', join(f.root, 'compose.env')],
    ...['--file', resolve('docker-compose.yml'), '--file', resolve('compose.stores.yml')],
    ...['--file', join(f.root, 'target.json'), '--file', hosts],
  ];
  const { compose, composeWithin, logs } = composeProcesses(f.context, args, f.root, {
    BEETLE_DATABASE_URL: server.url(DATABASE),
  });
  return {
    f: { ...f, compose, composeWithin, logs },
    server,
    releases: (attempts) => releaseRows(server, attempts),
    ledger: (attemptId) => ({
      rows: server.rows(
        DATABASE,
        `SELECT execution_charged, event_pending, snapshot_json FROM execution_records WHERE attempt_id=${literal(attemptId)} LIMIT 2`,
        524_288,
      ),
      allocations: server.rows(
        DATABASE,
        `SELECT charged_bytes FROM attempt_output_allocations WHERE attempt_id=${literal(attemptId)} LIMIT 2`,
      ),
    }),
  };
}

function releaseRows(server: PostgresServer, attempts: readonly string[]): unknown[] {
  assert(attempts.length > 0 && attempts.length <= 16);
  const list = attempts.map(literal).join(',');
  return server.rows(
    DATABASE,
    `SELECT a.id AS "attemptId", true AS "releaseTable",
      coalesce((SELECT json_agg(s.state) FROM (SELECT state FROM output_copy_releases WHERE attempt_id=a.id LIMIT 2) s), '[]'::json) AS "releaseStates",
      (SELECT count(*) FROM backend_retired_runs WHERE attempt_id=a.id)::int AS "backendTombstones"
     FROM unnest(ARRAY[${list}]::text[]) WITH ORDINALITY AS a(id, n) ORDER BY a.n`,
  );
}
