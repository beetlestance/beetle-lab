import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { hash } from '../compose/public.js';
import { modes } from './aggregate.js';
/** Telemetry's fixture: 4 VUs x 1000 iterations of one request, plus one readiness request. */
export const workPerTrial = 4000;
const program = `const h=require('node:http');const c={ready:0,work:0,unexpected:0};h.createServer((q,r)=>{
if(q.method==='GET'&&q.url==='/counts'){r.end(JSON.stringify(c));return;}
if(q.method==='GET'&&q.url==='/ready'){if(++c.ready>${modes.length})process.exit(3);r.end('ok');return;}
if(q.method!=='GET'||q.url!=='/work'){c.unexpected++;r.writeHead(404);r.end();return;}
if(++c.work>${modes.length * workPerTrial})process.exit(5);setTimeout(()=>r.end('ok'),10);}).listen(8080,'0.0.0.0');`;

/**
 * Replaces the fixture target with a fixed 10 ms responder. One CPU keeps the target from
 * being the bottleneck; both modes share it, so its own cost cancels in each pair.
 */
export async function writeTarget(path: string) {
  await writeFile(
    path,
    JSON.stringify({
      services: { 'synthetic-target': { entrypoint: ['node', '-e', program], cpus: 1, mem_limit: '128m' } },
    }),
    { flag: 'wx', mode: 0o600 },
  );
  return hash(program);
}
export interface Counts {
  readonly ready: number;
  readonly work: number;
  readonly unexpected: number;
}
/** One trial must reach the target exactly once for readiness and `workPerTrial` times for work. */
export function trialRequests(before: Counts, after: Counts) {
  const delta = { ready: after.ready - before.ready, work: after.work - before.work, unexpected: after.unexpected };
  assert.deepEqual(delta, { ready: 1, work: workPerTrial, unexpected: 0 }, 'Trial target requests differ');
  return delta;
}
