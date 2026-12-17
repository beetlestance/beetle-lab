import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,expect,it} from 'vitest';
import {comparison} from './compare.js';
import {fixture} from './snapshot-fixture.js';
import {attemptDirectories,decide,projectAttempt} from './projection.js';
let root='';
beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),'beetle-telemetry-projection-'));});
afterEach(async()=>{await rm(root,{recursive:true,force:true});});
async function attempt(name:string,...slowIndices:number[]){
 const f=fixture();
 for(const slowIndex of slowIndices)Object.assign(f.component.results[slowIndex]!.calibration,{durationMs:460,segmentsMs:[455,460,470]});
 const derived=comparison(f.component,f.input.results.points);f.input.results.comparison=derived;f.input.status=derived.verdict;
 const directory=join(root,name);await mkdir(directory);
 await writeFile(join(directory,'outcome-private.json'),JSON.stringify({...f.input,harnessNode:'v24.1.0'}));
 await writeFile(join(directory,'component-private.json'),JSON.stringify(f.component));
 await writeFile(join(directory,'installation-owner.json'),JSON.stringify({installationId:f.expected.installationId}));
 return {revision:f.expected.revision,architecture:f.expected.architecture,harnessNode:'v24.1.0'};
}
it('keeps the inconclusive first attempt beside the clean repeat that decides',async()=>{
 const expected=await attempt('attempt-1',2,6);await attempt('attempt-2');
 const directories=await attemptDirectories(root);expect(directories).toHaveLength(2);
 const attempts=[];for(const directory of directories)attempts.push(await projectAttempt(directory,expected));
 expect(attempts.map(item=>item.verdict)).toEqual(['inconclusive','passed']);
 expect(attempts[0]!.facts!.comparison.host.slowIndices).toEqual([2,6]);
 expect(decide(attempts)).toEqual({attempts:2,verdicts:['inconclusive','passed'],outcome:'passed'});
});
it('fails twice-inconclusive, a missing repeat and an unexpected repeat',async()=>{
 const expected=await attempt('attempt-1',2,6);await attempt('attempt-2',4,9);
 const attempts=[];for(const directory of await attemptDirectories(root))attempts.push(await projectAttempt(directory,expected));
 expect(decide(attempts).outcome).toBe('inconclusive-twice');
 expect(decide(attempts.slice(0,1)).outcome).toBe('failed');
 expect(decide([{verdict:'target-missed'},{verdict:'passed'}]).outcome).toBe('failed');
});
it('passes on three clean pairs beside one slowed pair (decision 062 amended)',async()=>{
 const expected=await attempt('attempt-1',6);const projected=await projectAttempt(join(root,'attempt-1'),expected);
 expect(projected).toMatchObject({verdict:'passed',facts:{comparison:{cleanPairs:3,host:{slowIndices:[6],hostStable:false}}}});
});
it('projects no evidence from a malformed attempt or an unexpected layout',async()=>{
 const expected=await attempt('attempt-1');
 expect((await projectAttempt(join(root,'attempt-1'),{...expected,harnessNode:'v24.9.9'})).verdict).toBe('failed');
 expect((await projectAttempt(join(root,'absent'),expected))).toMatchObject({verdict:'failed',facts:null});
 await mkdir(join(root,'attempt-3'));expect(await attemptDirectories(root)).toEqual([]);
});
