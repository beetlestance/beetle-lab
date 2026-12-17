import {expect,it} from 'vitest';
import {comparison} from './compare.js';
import {modes} from './config.js';
import type {Point} from './observe.js';
const clean=Array.from({length:10},()=>400);
function calibration(durationMs:number){return {durationMs,segmentsMs:[durationMs-1,durationMs,durationMs+2],threadCpuMs:durationMs*3};}
function series(walls:readonly number[],calibrations:readonly number[]=clean){
 const results=modes.map((mode,index)=>({index,mode,warmup:index<2,wallMs:walls[index]!,calibration:calibration(calibrations[index]!),hostStealTicks:0,
  final:{numeric:{requestCount:4000,durationCount:4000},completeness:'complete',outcome:'passed'}}));
 const points:Point[]=modes.flatMap((mode,index)=>[0,1].map(n=>({index,mode,at:index*2000+n*1000,cpuNanos:index*10000000+n*1000000,
  memoryBytes:100000000,anonymousBytes:90000000,processes:1,summedRssBytes:110000000,largestProcessRssBytes:110000000})));
 return {report:{status:'passed',orderlyDrained:true,results},points};
}
function fixture(onMs=10400,calibrations:readonly number[]=clean){
 return series(modes.map((mode,index)=>index<2?40000:mode==='on'?onMs:10000),calibrations);
}
it('uses all four balanced pairs and excludes both warm-up times',()=>{
 const f=fixture();const result=comparison(f.report,f.points);expect(result.pairs).toHaveLength(4);
 expect(result.offMs).toBe(40000);expect(result.onMs).toBe(41600);expect(result.additionalWallPercent).toBeCloseTo(4);expect(result.targetMet).toBe(true);
 expect(result).toMatchObject({verdict:'passed',host:{hostStable:true,medianMs:400,slowIndices:[]}});
});
it('retains a measured target miss instead of weakening the five-percent target',()=>{
 const f=fixture(10600);expect(comparison(f.report,f.points)).toMatchObject({targetPercent:5,targetMet:false,verdict:'target-missed'});
});
it('refuses incomplete work, changed mode ordering and missing resource observations',()=>{
 const f=fixture();f.report.results[3]!.final.numeric.requestCount=3999;expect(()=>comparison(f.report,f.points)).toThrow();
 const g=fixture();g.report.results[2]!.mode='on';expect(()=>comparison(g.report,g.points)).toThrow();
 const h=fixture();expect(()=>comparison(h.report,h.points.filter(point=>point.index!==4))).toThrow();
});
it('records each trial calibration and steal delta and refuses a missing or inconsistent calibration',()=>{
 const f=fixture();const result=comparison(f.report,f.points);
 expect(result.trials[5]).toMatchObject({calibration:{durationMs:400,segmentsMs:[399,400,402],threadCpuMs:1200},hostStealTicks:0});
 const g=fixture();g.report.results[4]!.hostStealTicks=null as unknown as number;expect(comparison(g.report,g.points).trials[4]!.hostStealTicks).toBeNull();
 const h=fixture();h.report.results[4]!.calibration.threadCpuMs=null as unknown as number;expect(comparison(h.report,h.points).trials[4]!.calibration.threadCpuMs).toBeNull();
 const a=fixture();delete (a.report.results[6] as {calibration?:unknown}).calibration;expect(()=>comparison(a.report,a.points)).toThrow();
 const b=fixture();b.report.results[6]!.calibration.durationMs=402;expect(()=>comparison(b.report,b.points)).toThrow();
 const c=fixture();c.report.results[6]!.calibration.segmentsMs=[400,400];expect(()=>comparison(c.report,c.points)).toThrow();
 const d=fixture();d.report.results[6]!.hostStealTicks=-1;expect(()=>comparison(d.report,d.points)).toThrow();
});
it('sets aside a slowed pair, withholds the verdict below three clean pairs, never for a slow warm-up',()=>{
 const slow=[...clean];slow[7]=441;
 const one=comparison(fixture(10400,slow).report,fixture().points);
 expect(one).toMatchObject({cleanPairs:3,targetMet:true,verdict:'passed',host:{slowIndices:[7],hostStable:false}});
 expect(one.pairs.map(pair=>pair.clean)).toEqual([true,true,false,true]);expect(one.offMs).toBe(30000);expect(one.onMs).toBe(31200);
 expect(comparison(fixture(10600,slow).report,fixture().points)).toMatchObject({cleanPairs:3,targetMet:false,verdict:'inconclusive'});
 const samePair=[...clean];samePair[4]=441;samePair[5]=445;
 expect(comparison(fixture(10400,samePair).report,fixture().points)).toMatchObject({cleanPairs:3,verdict:'passed'});
 const twoPairs=[...clean];twoPairs[2]=441;twoPairs[6]=441;
 expect(comparison(fixture(10400,twoPairs).report,fixture().points)).toMatchObject({cleanPairs:2,additionalWallPercent:null,targetMet:false,verdict:'inconclusive'});
 const warm=[...clean];warm[0]=900;warm[1]=800;
 expect(comparison(fixture(10600,warm).report,fixture().points)).toMatchObject({verdict:'target-missed',host:{hostStable:true}});
 expect(comparison(fixture(10400,warm).report,fixture().points)).toMatchObject({verdict:'passed'});
});
// Wall times of four published arm64 reports; calibration is synthetic, scaled from each trial's
// measured agent CPU-seconds for the identical 4000 requests (the throughput the host gave the VM).
const cpu=(seconds:readonly number[])=>seconds.map(value=>Math.round(value*60));
const published={
 '2.2.1 attempt 1 (16649191921)':{walls:[15300,13633,12905,16808,15501,12723,12710,12544,12593,12604],cpu:[8.8,7.4,6.3,9.1,7.7,5.5,5.6,6.3,6.3,6.1],gate:false,verdict:'inconclusive'},
 '2.2.1 rerun (16666752422)':{walls:[13006,13049,12014,12660,12481,12369,12387,12537,12084,12079],cpu:[6.5,7.0,5.5,5.8,5.8,5.7,5.0,5.4,5.7,5.4],gate:true,verdict:'passed'},
 '2.4.0 attempt 1 (17056684544)':{walls:[14168,13696,12263,13413,16847,15790,14947,15822,14692,14051],cpu:[7.6,7.3,5.8,6.6,9.5,8.8,8.1,8.6,8.4,7.1],gate:false,verdict:'inconclusive'},
 '2.4.0 rerun (17087377424)':{walls:[13081,13433,12327,12970,12854,12654,12694,12829,12899,12376],cpu:[7.1,7.7,5.9,6.3,6.3,6.1,5.6,5.8,6.3,6.0],gate:true,verdict:'passed'},
};
for(const [name,row] of Object.entries(published))it(`flags the published false failure shapes and keeps their reruns: ${name}`,()=>{
 const f=series(row.walls,cpu(row.cpu));expect(comparison(f.report,f.points)).toMatchObject({targetMet:row.gate,verdict:row.verdict});
});
