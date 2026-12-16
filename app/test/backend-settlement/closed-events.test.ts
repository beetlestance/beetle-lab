import { expect,it } from 'vitest';
import { fixture } from './fixture.js';

// Decision 055: a Run finalized over a closed event log is deleted like any other terminal Run.
it('retires and settles a closed-log Run, purging its closure with its stored prefix',()=>{
 const f=fixture(1,true);
  expect(f.db.prepare('SELECT reason,durable_through,closed_through,ack_confirmed_through FROM event_closures').all())
   .toEqual([{reason:'quota_exhausted',durable_through:0,closed_through:2,ack_confirmed_through:2}]);
  expect(f.release.retirement.closure.finalAgentSeq).toBe(2);
  expect(f.settle()).toMatchObject({version:1,key:f.key});
  for(const table of ['runs','event_closures','event_cursors','run_events'])
   expect(f.db.prepare(`SELECT count(*) n FROM ${table}`).get()?.n).toBe(0);
  expect(f.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
