/**
 * Offline output ledger of the `copy-release` case (decision 069), read from the agent Journal
 * only while the agent is stopped. For each attempt it computes what admission counted for the
 * hold before its copy was released, with the expression of agent/src/journal/disk-retention/facts.ts
 * minus the cleanup-receipt filter. Late history is taken as LIVE_HISTORY_BYTES, without the
 * agent's 256-byte stopped-row allowance, so the charge is a lower bound and the verdict stays sound.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { LIVE_HISTORY_BYTES } from '@beetle/contracts/api';
import type { Fixture } from '../compose/fixture.js';
import { offlineJson } from './offline.js';
import { poolLedger } from './pool-values.js';
import type { PoolLedger } from './pool-values.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const program = String.raw`
const {DatabaseSync}=require('node:sqlite');const [file,late,...attempts]=process.argv.slice(1);
const db=new DatabaseSync(file,{readOnly:true,timeout:1000});try{db.exec('PRAGMA query_only=ON');
const c=JSON.parse(db.prepare('SELECT configuration_json j FROM admission_settings WHERE id=1').get().j);
const q=db.prepare("SELECT d.output_bytes held,CASE WHEN c.attempt_id IS NULL THEN d.output_bytes ELSE MIN(d.output_bytes,json_extract(s.source_json,'$.manifest.verifiedBytes')+COALESCE(h.charged_bytes,?)) END retained FROM disk_holds d LEFT JOIN output_delivery_closures c ON c.attempt_id=d.attempt_id LEFT JOIN output_sources s ON s.attempt_id=c.attempt_id LEFT JOIN stopped_delivery_observations h ON h.attempt_id=c.attempt_id WHERE d.attempt_id=?");
const holds=attempts.map(a=>{const r=q.get(Number(late),a);if(!r)process.exit(4);return {attemptId:a,heldBytes:r.held,retainedBytes:r.retained}});
const text=JSON.stringify({poolOutputBytes:c.pool.outputBytes,holds});if(text.length>65536)process.exit(3);console.log(text)}finally{db.close()}`;

/** The agent must already be stopped; holds come back in the order of `attempts`. */
export function readPoolLedger(f: Fixture, installation: string, attempts: readonly string[]): PoolLedger {
  assert(attempts.length > 0 && attempts.length <= 16 && attempts.every((id) => uuid.test(id)));
  const journal = join(f.home, 'data/agent/journal/journal.sqlite');
  const late = String(LIVE_HISTORY_BYTES);
  const ledger = poolLedger(
    offlineJson(f, installation, 'data/agent/journal', [program, journal, late, ...attempts]),
    attempts.length,
  );
  assert.deepEqual(
    ledger.holds.map((hold) => hold.attemptId),
    attempts,
  );
  return ledger;
}
