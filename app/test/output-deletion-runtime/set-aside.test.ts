import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fixture} from './fixture.js';
import {settlementFixture} from './settlement-fixture.js';
import {retirementFixture} from './retirement-fixture.js';
import {cleaned} from '../output-deletion/cleanup-ack/fixture.js';
import {startOutputDeletionRuntime} from '../../src/application/output-deletion-runtime/index.js';
import {OutputByteError} from '../../src/ports/output-bytes.js';
import {StorageError} from '../../src/adapters/outbound/sqlite/protocol.js';
import {id} from '../files/output-bytes/fixture.js';
import type {OutputDeletionFile,OutputDeletionFileKey} from '../../src/ports/output-deletion-metadata.js';
beforeEach(()=>vi.useFakeTimers());afterEach(()=>vi.useRealTimers());
const tick=(ms=0)=>vi.advanceTimersByTimeAsync(ms);

it.each(['integrity','custody_missing'] as const)('sets aside a deletion whose file is refused (%s) and keeps removing the others',async code=>{
 const f=fixture();const other={...f.summary,id:id(20)};const stderr=vi.spyOn(process.stderr,'write').mockReturnValue(true);
 f.metadata.scan.mockImplementation(async query=>query.cursor?{items:[other],nextCursor:null}:{items:[f.summary],nextCursor:'next'});
 f.metadata.reserveControl.mockImplementation((async (key:{id:string})=>structuredClone(key.id===other.id?other:f.summary)) as never);
 f.metadata.getFile.mockImplementation((async (key:OutputDeletionFileKey):Promise<OutputDeletionFile>=>({...f.current(),deletionId:key.id,phase:'pending_preparation',version:1,namespaceIdentity:null,preparationIdentity:null})) as never);
 f.metadata.recordPlan.mockImplementation((async ({key}:{key:OutputDeletionFileKey}):Promise<OutputDeletionFile>=>({...f.current(),deletionId:key.id,version:2,phase:'prepared',namespaceIdentity:f.plan.namespaceIdentity,preparationIdentity:f.plan.preparationIdentity})) as never);
 f.files.prepareRemoval.mockImplementation(intent=>intent.deletionId===f.summary.id
  ?{result:Promise.reject(new OutputByteError(code)),settled:Promise.resolve()}
  :{result:Promise.resolve({...structuredClone(f.plan),deletionId:intent.deletionId}),settled:Promise.resolve()});
 const runtime=f.start();await tick(200);
 expect(f.onFailure).not.toHaveBeenCalled();
 expect(f.files.prepareRemoval.mock.calls.filter(([intent])=>intent.deletionId===f.summary.id)).toHaveLength(1);
 expect((f.metadata.recordPlan.mock.calls as unknown as [{key:{id:string}}][]).map(([write])=>write.key.id)).toContain(other.id);
 expect((f.metadata.recordPlan.mock.calls as unknown as [{key:{id:string}}][]).map(([write])=>write.key.id)).not.toContain(f.summary.id);
 expect(stderr.mock.calls.map(([line])=>String(line)).find(line=>line.includes('deletion_set_aside'))).toContain(`"code":"${code}"`);
 stderr.mockRestore();await runtime.close();
});
it('still fences a native refusal that is not about one file',async()=>{
 const f=fixture();f.files.prepareRemoval.mockImplementation(()=>({result:Promise.reject(new OutputByteError('invalid_input')),settled:Promise.resolve()}));
 const runtime=f.start();await tick();expect(f.onFailure).toHaveBeenCalledTimes(1);await expect(runtime.close()).rejects.toMatchObject({code:'invalid_input'});
});
it('sets aside a refused settlement without granting credit and keeps the file lane running',async()=>{
 const f=settlementFixture();const before=f.source.usage();const stderr=vi.spyOn(process.stderr,'write').mockReturnValue(true);
 f.settlementStore.settle.mockRejectedValue(new StorageError('conflict'));
 const runtime=startOutputDeletionRuntime(f.options);await tick(200);
 expect(f.settlementStore.settle).toHaveBeenCalledTimes(1);expect(f.onFailure).not.toHaveBeenCalled();
 expect(f.source.usage()).toBe(before);expect(f.files.remove).toHaveBeenCalled();
 stderr.mockRestore();await runtime.close();
});
it('still fences a settlement store that becomes unavailable',async()=>{
 const f=settlementFixture();f.settlementStore.settle.mockRejectedValue(new StorageError('unavailable'));
 const runtime=startOutputDeletionRuntime(f.options);await tick(25);
 expect(f.onFailure).toHaveBeenCalledTimes(1);await expect(runtime.close()).rejects.toThrow();
});
// Decision 064: metadata set the deletion's attempt aside; the lane skips it, the others go on.
it('skips a retirement whose attempt metadata set aside and retires the next deletion',async()=>{
 const f=retirementFixture();const other={...f.summary,id:id(21)};const stderr=vi.spyOn(process.stderr,'write').mockReturnValue(true);
 f.retirement.scanRetirements.mockResolvedValueOnce({items:[f.summary,other],nextCursor:null}).mockResolvedValue({items:[],nextCursor:null});
 f.retirement.reserveControl.mockImplementation((async (key:{id:string})=>structuredClone(key.id===other.id?other:f.summary)) as never);
 f.retirement.retirementRequest.mockImplementation((async (key:{id:string})=>{
  if(key.id===f.summary.id)throw new StorageError('attempt_set_aside');return {...f.request,deletionId:other.id};}) as never);
 f.gateway.retireOutput.mockImplementation(async request=>({ok:true,value:cleaned(request)}));
 const runtime=startOutputDeletionRuntime(f.options);await tick(200);
 expect(f.onFailure).not.toHaveBeenCalled();
 expect(f.gateway.retireOutput.mock.calls.map(([request])=>request.deletionId)).toEqual([other.id]);
 expect(stderr.mock.calls.map(([line])=>String(line)).find(line=>line.includes('deletion_set_aside'))).toContain('"code":"attempt_set_aside"');
 stderr.mockRestore();await runtime.close();
});
it('still fences a retirement request that fails for any other reason',async()=>{
 const f=retirementFixture();f.retirement.retirementRequest.mockRejectedValue(new StorageError('unavailable'));
 const runtime=startOutputDeletionRuntime(f.options);await tick(25);
 expect(f.onFailure).toHaveBeenCalledTimes(1);await expect(runtime.close()).rejects.toThrow();
});
it('skips a settlement whose attempt metadata set aside without granting credit',async()=>{
 const f=settlementFixture();const before=f.source.usage();const stderr=vi.spyOn(process.stderr,'write').mockReturnValue(true);
 f.settlement.retirementRequest.mockRejectedValue(new StorageError('attempt_set_aside'));
 const runtime=startOutputDeletionRuntime(f.options);await tick(200);
 expect(f.settlementStore.settle).not.toHaveBeenCalled();expect(f.onFailure).not.toHaveBeenCalled();
 expect(f.source.usage()).toBe(before);expect(f.files.remove).toHaveBeenCalled();
 stderr.mockRestore();await runtime.close();
});
