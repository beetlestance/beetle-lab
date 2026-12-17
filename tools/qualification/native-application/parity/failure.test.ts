import {AssertionError} from 'node:assert';
import {expect,it} from 'vitest';
import {parityFailure,publicParityFailure} from './failure.js';
import {publicFailure} from '../conformance/failure.js';
const canary='PRIVATE_SECRET';const revision='a'.repeat(40);
it('captures only a fixed parity source location from a private assertion',()=>{
 const error=new AssertionError({message:canary,actual:canary,expected:'finished'});
 error.stack='AssertionError: '+canary+'\n at settled (/private/native-application/parity/result.ts:17:3)';
 expect(publicParityFailure(parityFailure(error))).toEqual({code:'assertion',site:{file:'parity-result',line:17,column:3},publicStatus:null,settlement:null});
});
it('bounds and strips uploaded code, location and HTTP facts',()=>{
 const value=publicParityFailure({code:canary,site:{file:canary,line:10000,column:1},publicStatus:600,private:canary});
 expect(value).toEqual({code:'internal',site:null,publicStatus:null,settlement:null});expect(JSON.stringify(value)).not.toContain(canary);
 expect(publicParityFailure({code:'public_api',site:{file:'public-api',line:14,column:11},publicStatus:503})).toEqual({code:'public_api',site:{file:'public-api',line:14,column:11},publicStatus:503,settlement:null});
 for(const line of [0,-1,1.5,Infinity])expect(publicParityFailure({site:{file:'parity-run',line,column:1}}).site).toBeNull();
});
it('names why a run settled without finishing, from closed enums only',()=>{
 const error=Object.assign(new AssertionError({message:canary}),{settlement:{state:'errored',outcome:'inconclusive',validationStatus:'pending',reason:'budget_unavailable',note:canary}});
 error.stack='AssertionError: '+canary+'\n at settled (/private/native-application/parity/result.ts:22:13)';
 const value=publicParityFailure(parityFailure(error));
 expect(value.settlement).toEqual({state:'errored',outcome:'inconclusive',validationStatus:'pending',reason:'budget_unavailable'});
 expect(JSON.stringify(value)).not.toContain(canary);
 expect(publicParityFailure({code:'assertion',settlement:{state:'cancelled',outcome:canary,validationStatus:canary,reason:canary}}).settlement).toEqual({state:'cancelled',outcome:null,validationStatus:null,reason:null});
 expect(publicParityFailure({code:'assertion',settlement:{state:canary,reason:'timeout'}}).settlement).toBeNull();
});
it('locates parallel case failures and carries them into the public conformance row',()=>{
 const error=new AssertionError({message:canary,actual:canary,expected:'isolated'});
 error.stack='AssertionError: '+canary+'\n at waitReason (/private/native-application/parallel/observe.ts:91:7)';
 const failure=parityFailure(error);
 expect(publicParityFailure(failure)).toEqual({code:'assertion',site:{file:'parallel-observe',line:91,column:7},publicStatus:null,settlement:null});
 const row={sourceRevision:revision,architecture:'amd64',status:'failed',phase:'isolated-queue',cleanupVerified:true,failure,private:canary};
 const value=publicFailure(row,'parallel-isolated',revision, 'amd64');expect(value.diagnosis?.site?.file).toBe('parallel-observe');expect(JSON.stringify(value)).not.toContain(canary);
});
it('adds diagnosis only to source-bound engine failures without a partial pass',()=>{
 const row={sourceRevision:revision,architecture:'amd64',status:'failed',phase:'executors',cleanupVerified:true,
 failure:{code:'assertion',site:{file:'parity-result',line:17,column:3},private:canary},private:canary};
 const value=publicFailure(row,'engine-executors',revision, 'amd64');expect(value.status).toBe('failed');expect(value.diagnosis?.site?.line).toBe(17);expect(JSON.stringify(value)).not.toContain(canary);
 expect(publicFailure({...row,sourceRevision:'b'.repeat(40)},'engine-executors',revision, 'amd64').diagnosis).toBeNull();
 expect(publicFailure(row,'control-rss',revision, 'amd64').diagnosis).toBeNull();
});
it('locates long-stream and repeated-memory failures with the stream run settlement',()=>{
 const error=Object.assign(new AssertionError({message:canary}),{settlement:{state:'errored',outcome:'inconclusive',validationStatus:'pending',reason:'engine_crash'}});
 error.stack='AssertionError: '+canary+'\n at finishedCleanly (/private/native-application/soak/window.ts:24:9)\n at longWindow (/private/native-application/soak/window.ts:84:5)';
 const row={sourceRevision:revision,architecture:'amd64',status:'failed',phase:'stream',cleanupVerified:true,failure:parityFailure(error)};
 const value=publicFailure(row,'long-stream',revision, 'amd64');
 expect(value.diagnosis).toEqual({code:'assertion',site:{file:'soak-window',line:24,column:9},publicStatus:null,settlement:{state:'errored',outcome:'inconclusive',validationStatus:'pending',reason:'engine_crash'}});
 const numeric=new AssertionError({message:canary});numeric.stack='AssertionError: '+canary+'\n at numericEvidence (/private/native-application/bounded-load/numeric.ts:49:3)';
 expect(publicFailure({...row,phase:'final',failure:parityFailure(numeric)},'repeated-memory',revision, 'amd64').diagnosis?.site).toEqual({file:'bounded-load-numeric',line:49,column:3});
 const memory=new AssertionError({message:canary});memory.stack='AssertionError: '+canary+'\n at tail (/private/native-application/bounded-load/memory.ts:29:9)\n at memoryFacts (/private/native-application/bounded-load/run.ts:167:20)';
 expect(publicFailure({...row,phase:'memory-facts',failure:parityFailure(memory)},'repeated-memory',revision, 'amd64').diagnosis?.site).toEqual({file:'bounded-load-memory',line:29,column:9});
 expect(JSON.stringify(value)).not.toContain(canary);
});
