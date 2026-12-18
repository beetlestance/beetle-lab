/**
 * Offline copy-release facts (decision 057) through a capped UID 1000 helper of the backend
 * image, read only after the backend and agent stopped (each holds an exclusive lease).
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Fixture } from '../compose/fixture.js';
import { copyReleaseFact } from './values.js';
import type { CopyReleaseFact } from './values.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const programs = {
  backend: String.raw`
const {DatabaseSync}=require('node:sqlite');const [file,...attempts]=process.argv.slice(1);
const db=new DatabaseSync(file,{readOnly:true,timeout:1000});try{db.exec('PRAGMA query_only=ON');
const table=!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='output_copy_releases'").get();
const rows=attempts.map(a=>({attemptId:a,releaseTable:table,
 releaseStates:table?db.prepare('SELECT state FROM output_copy_releases WHERE attempt_id=? LIMIT 2').all(a).map(r=>r.state):[],
 backendTombstones:db.prepare('SELECT count(*) n FROM backend_retired_runs WHERE attempt_id=?').get(a).n}));
const text=JSON.stringify(rows);if(text.length>65536)process.exit(3);console.log(text)}finally{db.close()}`,
  agent: String.raw`
const {DatabaseSync}=require('node:sqlite');const [file,...attempts]=process.argv.slice(1);
const db=new DatabaseSync(file,{readOnly:true,timeout:1000});try{db.exec('PRAGMA query_only=ON');
const one=(sql,a)=>db.prepare(sql).get(a).n;const rows=attempts.map(a=>({attemptId:a,
 cleanupReceipts:one('SELECT count(*) n FROM output_cleanup_receipts WHERE attempt_id=?',a),
 holds:one('SELECT count(*) n FROM disk_holds WHERE attempt_id=?',a),
 agentTombstones:one('SELECT count(*) n FROM retired_attempts WHERE attempt_id=?',a)}));
const text=JSON.stringify(rows);if(text.length>65536)process.exit(3);console.log(text)}finally{db.close()}`,
} as const;

/** One capped read of `directory` under the home; the program prints at most 64 KiB of JSON. */
export function offlineJson(f: Fixture, installation: string, directory: string, args: string[]): unknown {
  const path = join(f.home, directory);
  const text = f.docker.run([
    ...['run', '--rm', '--pull', 'never', '--network', 'none', '--read-only', '--user', '1000:1000'],
    ...['--label', `dev.beetle.installation=${installation}`, '--cpus', '1', '--memory', '256m'],
    ...['--pids-limit', '64', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true'],
    ...['--mount', `type=bind,source=${path},target=${path}`, '--entrypoint', 'node'],
    ...[f.images.backend!, '-e', ...args],
  ]);
  assert(Buffer.byteLength(text) <= 65536);
  return JSON.parse(text) as unknown;
}

function helper(f: Fixture, installation: string, directory: string, args: string[]): unknown[] {
  const rows = offlineJson(f, installation, directory, args);
  assert(Array.isArray(rows));
  return rows;
}

/**
 * The backend's rows of `programs.backend` (`attemptId`, `releaseTable`, `releaseStates`,
 * `backendTombstones`) read elsewhere: plan P7's PostgreSQL metadata (external-postgres/metadata.ts).
 */
export type BackendReleaseRows = (attempts: readonly string[]) => unknown[];

/** One fact per attempt, in the order given; both services must already be stopped. */
export function copyReleaseFacts(
  f: Fixture,
  installation: string,
  attempts: readonly string[],
  backendRows?: BackendReleaseRows,
): CopyReleaseFact[] {
  assert(attempts.length > 0 && attempts.length <= 16 && attempts.every((id) => uuid.test(id)));
  const metadata = join(f.home, 'data/backend/metadata.sqlite');
  const journal = join(f.home, 'data/agent/journal/journal.sqlite');
  const backend = backendRows
    ? backendRows(attempts)
    : helper(f, installation, 'data/backend', [programs.backend, metadata, ...attempts]);
  const agent = helper(f, installation, 'data/agent/journal', [programs.agent, journal, ...attempts]);
  assert(backend.length === attempts.length && agent.length === attempts.length);
  return attempts.map((attemptId, index) => {
    const b = backend[index] as Record<string, unknown>;
    const a = agent[index] as Record<string, unknown>;
    assert(b.attemptId === attemptId && a.attemptId === attemptId);
    return copyReleaseFact({ ...b, ...a });
  });
}
