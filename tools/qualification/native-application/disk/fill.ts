import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Fixture } from '../compose/fixture.js';
import { fullStorageVolumeBytes, type setup } from './fixture.js';
/** Ballast first written by its own helper, so neither helper's 256 MiB cgroup is charged the whole tmpfs fill. */
const ballastBlocks = 2560;
const program = `
const f=require('node:fs'),assert=require('node:assert/strict');
const [home,action]=process.argv.slice(1),path=home+'/qualification-filler',ballast=home+'/qualification-ballast';
const size=${fullStorageVolumeBytes}n,block=Buffer.alloc(65536,0x61);
const space=()=>{const s=f.statfsSync(home,{bigint:true});assert.equal(s.type,16914836n);assert.equal(s.bsize*s.blocks,size);return Number(s.bavail*s.bsize);};
const owned=(p)=>{const s=f.lstatSync(p);assert(s.isFile()&&s.nlink===1&&s.uid===1000&&s.gid===1000&&(s.mode&511)===384);};
if(action==='ballast'){
 const before=space(),fd=f.openSync(ballast,'wx',0o600);let written=0;
 try{for(let i=0;i<${ballastBlocks};i++){const count=f.writeSync(fd,block);assert.equal(count,65536);written+=count;}}
 finally{f.closeSync(fd);}
 console.log(JSON.stringify({beforeBytes:before,ballastBytes:written,availableBytes:space()}));
}else if(action==='fill'){
 const before=space(),fd=f.openSync(path,'wx',0o600);let written=0,full=false;
 try{for(let i=0;i<=Number(size/65536n);i++){const count=f.writeSync(fd,block);assert(count>0);written+=count;}}
 catch(e){if(e.code!=='ENOSPC')throw e;full=true;}
 finally{f.closeSync(fd);}
 assert(full&&written<=Number(size));const available=space();assert(available<65536);
 console.log(JSON.stringify({nativeCode:'ENOSPC',beforeBytes:before,writtenBytes:written,availableBytes:available}));
}else{
 assert.equal(action,'free');owned(path);owned(ballast);
 f.unlinkSync(path);f.unlinkSync(ballast);const available=space();assert(available>0);console.log(JSON.stringify({freed:true,availableBytes:available}));
}`;
/** 'fill' writes the ballast, then fills to real ENOSPC; 'free' removes both owned files and nothing else. */
export function fill(f: Fixture, configured: ReturnType<typeof setup>, action: 'fill' | 'free') {
  const run = (step: string) => {
    const result: unknown = JSON.parse(
      f.docker.run([...configured.base, '--entrypoint', 'node', configured.image, '-e', program, f.home, step]),
    );
    assert(result && typeof result === 'object');
    return result;
  };
  return action === 'fill' ? { ballast: run('ballast'), ...run('fill') } : run('free');
}
export function prefix(
  f: Fixture,
  configured: ReturnType<typeof setup>,
  input: { scope: { organizationId: string; workspaceId: string }; id: string; sha256: string },
) {
  const path = join(
    f.home,
    'data/backend/inputs/staging',
    input.scope.organizationId,
    input.scope.workspaceId,
    input.id,
    input.sha256,
  );
  const code =
    "const f=require('node:fs'),c=require('node:crypto'),p=process.argv[1],s=f.lstatSync(p);if(!s.isFile()||s.size>65536||s.nlink!==1||s.uid!==1000)process.exit(3);console.log(JSON.stringify({bytes:s.size,sha256:c.createHash('sha256').update(f.readFileSync(p)).digest('hex')}))";
  const result: unknown = JSON.parse(
    f.docker.run([...configured.base, '--entrypoint', 'node', configured.image, '-e', code, path]),
  );
  assert(result && typeof result === 'object');
  return result;
}

export function absent(
  f: Fixture,
  configured: ReturnType<typeof setup>,
  input: { scope: { organizationId: string; workspaceId: string }; id: string; sha256: string },
) {
  const code =
    "const f=require('node:fs'),p=require('node:path');for(const root of ['staging','published']){const file=p.join(process.argv[1],root,...process.argv.slice(2));try{f.lstatSync(file);process.exit(3)}catch(e){if(e.code!=='ENOENT')throw e}}console.log(JSON.stringify({stagingAbsent:true,publishedAbsent:true}));";
  const result: unknown = JSON.parse(
    f.docker.run([
      ...configured.base,
      '--entrypoint',
      'node',
      configured.image,
      '-e',
      code,
      join(f.home, 'data/backend/inputs'),
      input.scope.organizationId,
      input.scope.workspaceId,
      input.id,
      input.sha256,
    ]),
  );
  assert.deepEqual(result, { stagingAbsent: true, publishedAbsent: true });
  return result;
}
