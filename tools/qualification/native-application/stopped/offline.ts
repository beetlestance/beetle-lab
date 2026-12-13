/**
 * Offline SQLite effects through a capped UID 1000 helper of the backend image, only while the
 * owning service is stopped (each serving process holds an exclusive lease). The fault is the one
 * the source tests install: an attempt-scoped RAISE(ABORT) trigger on the history insert.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Fixture } from '../compose/fixture.js';
import { record } from '../../resources/values.js';

const trigger = 'qualification_stopped_history_abort';
const tables = ['stopped_history_observations', 'stopped_delivery_observations'] as const;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const programs = {
  install: String.raw`
const {DatabaseSync}=require('node:sqlite');const [file,attempt,name,...tables]=process.argv.slice(1);
const db=new DatabaseSync(file,{timeout:1000});try{db.exec('BEGIN IMMEDIATE');
for(const t of tables)db.exec('CREATE TRIGGER '+name+'_'+t+' BEFORE INSERT ON '+t+" WHEN NEW.attempt_id='"+attempt+"' BEGIN SELECT RAISE(ABORT,'qualification stopped history failure'); END;");
db.exec('COMMIT');console.log(JSON.stringify(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='trigger' AND name LIKE ?").get(name+'_%')))}finally{db.close()}`,
  remove: String.raw`
const {DatabaseSync}=require('node:sqlite');const [file,attempt,name,...tables]=process.argv.slice(1);
const db=new DatabaseSync(file,{timeout:1000});try{db.exec('BEGIN IMMEDIATE');for(const t of tables)db.exec('DROP TRIGGER '+name+'_'+t);
db.exec('COMMIT');console.log(JSON.stringify(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='trigger' AND name LIKE ?").get(name+'_%')))}finally{db.close()}`,
  agent: String.raw`
const {DatabaseSync}=require('node:sqlite');const [file,...attempts]=process.argv.slice(1);
const db=new DatabaseSync(file,{readOnly:true,timeout:1000});try{db.exec('PRAGMA query_only=ON');
const one=(sql,a)=>db.prepare(sql).get(a).n;const rows=attempts.map(a=>({attemptId:a,
 absenceClosures:one('SELECT count(*) n FROM output_absence_closures WHERE attempt_id=?',a),
 deliveryClosures:one('SELECT count(*) n FROM output_delivery_closures WHERE attempt_id=?',a),
 observations:db.prepare('SELECT length(CAST(history_json AS BLOB)) bytes,charged_bytes charged FROM stopped_history_observations WHERE attempt_id=? UNION ALL SELECT length(CAST(history_json AS BLOB)),charged_bytes FROM stopped_delivery_observations WHERE attempt_id=?').all(a,a)}));
const text=JSON.stringify(rows);if(text.length>65536)process.exit(3);console.log(text)}finally{db.close()}`,
  backend: String.raw`
const {DatabaseSync}=require('node:sqlite');const [file,...attempts]=process.argv.slice(1);
const db=new DatabaseSync(file,{readOnly:true,timeout:1000});try{db.exec('PRAGMA query_only=ON');
const one=(sql,a)=>db.prepare(sql).get(a).n;const rows=attempts.map(a=>({attemptId:a,
 absenceReceipts:one('SELECT count(*) n FROM execution_output_absence_finalizations WHERE attempt_id=?',a),
 deliveryReceipts:one('SELECT count(*) n FROM execution_output_finalizations WHERE attempt_id=?',a),
 histories:db.prepare('SELECT bytes FROM execution_stopped_history WHERE attempt_id=? UNION ALL SELECT bytes FROM execution_source_stopped_history WHERE attempt_id=?').all(a,a).map(r=>r.bytes)}));
const text=JSON.stringify(rows);if(text.length>65536)process.exit(3);console.log(text)}finally{db.close()}`,
} as const;

function helper(f: Fixture, installation: string, directory: string, args: string[]): unknown {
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

const journal = (f: Fixture) => join(f.home, 'data/agent/journal/journal.sqlite');
const metadata = (f: Fixture) => join(f.home, 'data/backend/metadata.sqlite');

/** Installs (or removes) the attempt-scoped abort on both agent history tables; returns the trigger count. */
export function historyFault(f: Fixture, installation: string, attemptId: string, action: 'install' | 'remove') {
  assert(uuid.test(attemptId));
  const args = [programs[action], journal(f), attemptId, trigger, ...tables];
  const count = record(helper(f, installation, 'data/agent/journal', args)).n;
  assert.equal(count, action === 'install' ? tables.length : 0);
}

export interface AgentCustody {
  attemptId: string;
  absenceClosures: number;
  deliveryClosures: number;
  observations: { bytes: number; charged: number }[];
}
export interface BackendCustody {
  attemptId: string;
  absenceReceipts: number;
  deliveryReceipts: number;
  histories: number[];
}

export function agentCustody(f: Fixture, installation: string, attempts: readonly string[]): AgentCustody[] {
  assert(attempts.length > 0 && attempts.length <= 16 && attempts.every((id) => uuid.test(id)));
  const rows = helper(f, installation, 'data/agent/journal', [programs.agent, journal(f), ...attempts]);
  assert(Array.isArray(rows) && rows.length === attempts.length);
  return rows as AgentCustody[];
}

export function backendCustody(f: Fixture, installation: string, attempts: readonly string[]): BackendCustody[] {
  assert(attempts.length > 0 && attempts.length <= 16 && attempts.every((id) => uuid.test(id)));
  const rows = helper(f, installation, 'data/backend', [programs.backend, metadata(f), ...attempts]);
  assert(Array.isArray(rows) && rows.length === attempts.length);
  return rows as BackendCustody[];
}
