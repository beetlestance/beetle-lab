import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {calibrate,calibrationWork,readSteal,stealDelta,stealTicks} from './calibration.js';
it('runs the fixed workload in a worker and records a median of three verified segments',async()=>{
 expect(calibrationWork).toEqual({algorithm:'sha256',blockBytes:65536,warmupRounds:512,segmentRounds:4096});
 const result=await calibrate();expect(result.segmentsMs).toHaveLength(3);
 expect(result.durationMs).toBe([...result.segmentsMs].sort((a,b)=>a-b)[1]);
 for(const value of result.segmentsMs)expect(value).toBeGreaterThan(0);
 expect(result.threadCpuMs===null||result.threadCpuMs>0).toBe(true);
},30000);
it('fails rather than records when the worker cannot finish in time',async()=>{
 await expect(calibrate(1)).rejects.toThrow('Calibration deadline');
});
it('reads steal from the aggregate cpu line only and keeps unknown steal unknown',async()=>{
 expect(stealTicks('cpu  10 0 20 300 4 0 1 7 0 0\ncpu0 5 0 10 150 2 0 1 3 0 0\n')).toBe(7);
 expect(stealTicks('cpu0 5 0 10 150 2 0 1 3 0 0\n')).toBeNull();expect(stealTicks('cpu  10 0 20 300\n')).toBeNull();
 expect(stealTicks('cpu  10 0 20 300 4 0 1 x 0 0\n')).toBeNull();
 expect(stealDelta(7,19)).toBe(12);expect(stealDelta(null,19)).toBeNull();expect(stealDelta(19,7)).toBeNull();
 const directory=await mkdtemp(join(tmpdir(),'beetle-telemetry-steal-'));
 try{
  await writeFile(join(directory,'stat'),'cpu  10 0 20 300 4 0 1 42 0 0\n');expect(await readSteal(join(directory,'stat'))).toBe(42);
  expect(await readSteal(join(directory,'absent'))).toBeNull();
 }finally{await rm(directory,{recursive:true,force:true});}
});
