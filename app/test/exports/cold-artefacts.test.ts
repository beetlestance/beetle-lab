import {expect,it} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createOutputTransfers} from '../../src/application/output-transfer/index.js';
import {readColdPublishedArtefacts} from '../../src/adapters/outbound/sqlite/cold-inspection/index.js';
import {storageFixture,seed,scope} from '../storage/fixture.js';
import {createSuite,append,request} from '../storage/suites-fixture.js';
import {nativeFixture} from '../output-transfer/native-fixture.js';
import {options,createCommand} from './fixture.js';
import {sourceFixture,hash} from './source-fixture.js';
const f=storageFixture();
// Decision 049: a store move lists a published export artefact with the binding the export store publishes it by.
it('lists a ready export\'s published artefact from cold metadata',async()=>{
 const path=f.path();const config=options();const metadata=await f.open(path,config);await seed(metadata);
 const body=request();body.config.secrets=[];const revision=await append(metadata,await createSuite(metadata),60,body);
 const job=await metadata.exports.create(createCommand(revision.id));const key={scope,id:job.id};
 const claim=await metadata.exportExecutions.claim(key);if(claim.kind==='blocked')throw Error('claim');
 const original=await metadata.exportExecutions.original(key);const bytes=Buffer.from('synthetic standalone script\n');
 const e=sourceFixture(original,claim.control,bytes,'succeeded');
 await metadata.exportExecutions.observe({key,snapshot:e.snapshot,journalAuthority:e.binding.journalAuthority});
 const files=await nativeFixture();const gateway={output:()=>({source:async()=>({ok:true as const,value:e.envelope}),
  sourceChunk:async(r:{offset:number;length:number;artifactId:string;manifestDigest:string;sourceDigest:string})=>{const part=bytes.subarray(r.offset,r.offset+r.length);
   return {ok:true as const,value:{version:1 as const,manifestDigest:r.manifestDigest,sourceDigest:r.sourceDigest,artifactId:r.artifactId,offset:r.offset,
    nextOffset:r.offset+part.length,eof:r.offset+part.length===bytes.length,totalBytes:bytes.length,base64:part.toString('base64')}};}})};
 const service=createOutputTransfers({metadata:metadata.exportOutputs,gateway,files:files.store,freeSpaceReserveBytes:0,newWriterId:randomUUID,digest:hash});
 try{
  await metadata.exportOutputs.adopt({binding:e.binding,envelope:e.envelope});
  const final={binding:e.binding,sourceDigest:e.envelope.sourceDigest,manifestDigest:e.envelope.manifest.manifestDigest};
  await metadata.exportExecutions.finalize(final);
  const work=service.transfer(e.binding);expect((await work.result).kind).toBe('published');await work.settled;
  expect(await metadata.exportExecutions.finalize(final)).toMatchObject({state:'ready'});
  const state=await metadata.exportOutputs.load(e.binding);if(state.kind!=='adopted')throw Error('source');
  await service.close();await f.close(metadata);
  const db=new DatabaseSync(path,{readOnly:true});try{
   expect(readColdPublishedArtefacts(db,{lane:'runs',after:null})).toEqual({records:[],next:{lane:'exports',after:null}});
   expect(readColdPublishedArtefacts(db,{lane:'exports',after:null})).toEqual({records:[{binding:e.binding,artifact:state.artifacts[0]}],next:null});
  }finally{db.close();}
 }finally{await service.close();await files.dispose();}
});
