import assert from 'node:assert/strict';
import type {DatabaseSync} from 'node:sqlite';
import {initialize as prior023} from '../backend-settlement/prior023.js';
import {migration024} from '../../src/adapters/outbound/sqlite/migration024.js';
import {migrate025} from '../../src/adapters/outbound/sqlite/migration025.js';
import {migration026} from '../../src/adapters/outbound/sqlite/migration026.js';
import {migration027} from '../../src/adapters/outbound/sqlite/migration027.js';
import {migration028} from '../../src/adapters/outbound/sqlite/migration028.js';
import {migration029} from '../../src/adapters/outbound/sqlite/migration029.js';
import {migration030} from '../../src/adapters/outbound/sqlite/migration030.js';
import {registerBackendSettlement} from '../../src/adapters/outbound/sqlite/backend-settlement-guard/index.js';
import {registerRetentionAccounting} from '../../src/adapters/outbound/sqlite/retention-accounting-guard/index.js';
import {transaction} from '../../src/adapters/outbound/sqlite/transaction.js';
import {migration031} from '../../src/adapters/outbound/sqlite/migration031.js';
import {migration032} from '../../src/adapters/outbound/sqlite/migration032.js';
import {migration033} from '../../src/adapters/outbound/sqlite/migration033.js';
import {asSchema30} from './legacy030.js';
import {migration035} from '../../src/adapters/outbound/sqlite/migration035.js';
import {migration037} from '../../src/adapters/outbound/sqlite/migration037.js';
import {migration042} from '../../src/adapters/outbound/sqlite/migration042.js';
import {migration043} from '../../src/adapters/outbound/sqlite/migration043.js';
import {migration044} from '../../src/adapters/outbound/sqlite/migration044.js';
import {migration045} from '../../src/adapters/outbound/sqlite/migration045.js';
import {migration046} from '../../src/adapters/outbound/sqlite/migration046.js';
import {migration047} from '../../src/adapters/outbound/sqlite/migration047.js';
import {migrate048} from '../../src/adapters/outbound/sqlite/migration048.js';
import {migration049} from '../../src/adapters/outbound/sqlite/migration049.js';
import {migration050} from '../../src/adapters/outbound/sqlite/migration050.js';
import {migration051} from '../../src/adapters/outbound/sqlite/migration051.js';
import {migration052} from '../../src/adapters/outbound/sqlite/migration052.js';
import {migration053} from '../../src/adapters/outbound/sqlite/migration053.js';
import {migration054} from '../../src/adapters/outbound/sqlite/migration054.js';
import {migration055} from '../../src/adapters/outbound/sqlite/migration055.js';
import {migration041} from '../../src/adapters/outbound/sqlite/migration041.js';
import {migration040} from '../../src/adapters/outbound/sqlite/migration040.js';
import {migration039} from '../../src/adapters/outbound/sqlite/migration039.js';
import {migration038} from '../../src/adapters/outbound/sqlite/migration038.js';
import {migration036} from '../../src/adapters/outbound/sqlite/migration036.js';
import {migration034} from '../../src/adapters/outbound/sqlite/migration034.js';
function graph(db:DatabaseSync){
 return db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name").all();
}
export function shipped(version:number):DatabaseSync{
 const reference=prior023(':memory:');registerBackendSettlement(reference);registerRetentionAccounting(reference);
 transaction(reference,()=>reference.exec(migration024));transaction(reference,()=>migrate025(reference));
 const later=[migration026,migration027,migration028,migration029,migration030,migration031,migration032,migration033].slice(0,Math.min(version,33)-25);
 for(const sql of later)transaction(reference,()=>reference.exec(sql));
 const additions:[number,string][]=[[34,migration034],[35,migration035],[36,migration036],[37,migration037],[38,migration038],[39,migration039],[40,migration040],[41,migration041],[42,migration042],[43,migration043],[44,migration044],[45,migration045],[46,migration046],[47,migration047]];
 for(const [step,sql] of additions)if(step<=version)transaction(reference,()=>reference.exec(sql));
 if(version>=48)transaction(reference,()=>migrate048(reference));
 for(const [step,sql] of [[49,migration049],[50,migration050],[51,migration051],[52,migration052],[53,migration053],[54,migration054],[55,migration055]] as const)if(step<=version)transaction(reference,()=>reference.exec(sql));
 return reference;
}
/** Unknown schema refuses before asSchema30 mutates anything. */
function assertShipped(db:DatabaseSync,version:number):void{
 const reference=shipped(version);
 try{assert.deepEqual(graph(db),graph(reference),'Synthetic fixture schema differs from shipped source');}finally{reference.close();}
}
/** Test-only projection of an exact shipped synthetic schema; no retired identity may be rewound. */
export function asSchema27(db:DatabaseSync):void{
 const initial=Number(db.prepare('PRAGMA user_version').get()?.user_version);if(initial===27)return;
 assert([28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55].includes(initial),'Cannot project fixture to schema27');
 assert(!db.prepare('SELECT 1 FROM workspaces WHERE retired!=0 LIMIT 1').get(),'Cannot project fixture with retired workspace data');
 if(initial>=30)assert(!db.prepare('SELECT 1 FROM organizations WHERE retired!=0 LIMIT 1').get(),'Cannot project fixture with retired organization data');
 if(initial>=31){assertShipped(db,initial);asSchema30(db);}
 const version=Number(db.prepare('PRAGMA user_version').get()?.user_version);
 const reference=prior023(':memory:');registerBackendSettlement(reference);registerRetentionAccounting(reference);
 try{
  transaction(reference,()=>reference.exec(migration024));transaction(reference,()=>migrate025(reference));
  for(const sql of [migration026,migration027])transaction(reference,()=>reference.exec(sql));
  const target=graph(reference);transaction(reference,()=>reference.exec(migration028));
  if(version>=29)transaction(reference,()=>reference.exec(migration029));
  if(version>=30)transaction(reference,()=>reference.exec(migration030));
  assert.deepEqual(graph(db),graph(reference),'Synthetic fixture schema differs from shipped source');
  const current=graph(db);const wanted=new Map(target.map(row=>[row.name,row]));
  transaction(db,()=>{
   for(const row of current){
    if(row.type==='table')continue;
    if(wanted.get(row.name)?.sql!==row.sql){assert(typeof row.name==='string'&&/^[a-z_]+$/.test(row.name));assert(['trigger','index','view'].includes(String(row.type)));db.exec(`DROP ${row.type} ${row.name}`);}
   }
   for(const row of target)if(row.type!=='table'&&!current.some(value=>value.name===row.name&&value.sql===row.sql))db.exec(String(row.sql));
   db.exec('ALTER TABLE workspaces DROP COLUMN retired');
   if(version>=30)db.exec('ALTER TABLE organizations DROP COLUMN retired_slug;ALTER TABLE organizations DROP COLUMN retired');
   db.exec('PRAGMA user_version=27');assert.deepEqual(graph(db),target);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
 }finally{reference.close();}
}
