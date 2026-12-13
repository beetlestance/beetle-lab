/**
 * Node program run inside a capped helper container, as the engine's UID, against one stopped
 * output root. It edits files in place (same inode and mode), like an interrupted writer would, and
 * prints a bounded JSON probe. Only the two 4 KiB checkpoint slots are read whole; archive files are
 * only sized, and a corrupt-index edit reads at most 64 bytes of the referenced extent.
 */
export const FOREIGN_ATTEMPT = '00000000-0000-4000-8000-0000000000f5';

const helpers = String.raw`
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const [op,root,foreign]=process.argv.slice(1);
const names=['history-prefix-0.checkpoint','history-prefix-1.checkpoint'];
const sha=t=>crypto.createHash('sha256').update(t).digest('hex');
const safe=p=>{if(typeof p!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(p))throw Error('path');return path.join(root,p)};
const size=p=>{try{return fs.lstatSync(p).size}catch(e){if(e.code==='ENOENT')return null;throw e}};
function slot(name){const file=path.join(root,name);const bytes=size(file);if(bytes===null)return {name,bytes:null,valid:false};
 if(bytes>4096)throw Error('slot');const text=fs.readFileSync(file,'utf8');const lines=text.split('\n');
 if(lines.length!==3||lines[2]!==''||sha(lines[0])!==lines[1])return {name,bytes,valid:false};
 const prefix=JSON.parse(lines[0]).prefix;
 return {name,bytes,valid:true,windows:prefix.windows,attemptId:prefix.scope.attemptId,
  data:{path:prefix.data.relativePath,bytes:prefix.data.bytes},index:{path:prefix.index.relativePath,bytes:prefix.index.bytes},
  target:prefix.target?prefix.target.data.bytes:0}}
function probe(){const slots=names.map(slot);const valid=slots.filter(s=>s.valid).sort((a,b)=>b.windows-a.windows);
 const newest=valid[0]||null;
 return {slots,newest:newest&&newest.name,files:newest?{data:size(safe(newest.data.path)),index:size(safe(newest.index.path))}:null}}
function newest(){const p=probe();const s=p.slots.find(x=>x.name===p.newest);if(!s)throw Error('no checkpoint');return s}
`;

const operations = String.raw`
function edit(){
 if(op==='unlink-slots'){for(const n of names)fs.unlinkSync(path.join(root,n));return}
 if(op==='truncate-data'){const s=newest();const f=safe(s.data.path);if(size(f)<s.data.bytes||s.data.bytes<=10)throw Error('extent');
  fs.truncateSync(f,s.data.bytes-10);return}
 if(op==='corrupt-index'){const s=newest();const f=safe(s.index.path);const end=s.index.bytes-1;const start=Math.max(0,end-64);
  const fd=fs.openSync(f,'r+');try{const b=Buffer.alloc(end-start);fs.readSync(fd,b,0,b.length,start);
   let i=b.length-1;while(i>=0&&(b[i]<48||b[i]>57))i--;if(i<0)throw Error('digit');
   fs.writeSync(fd,Buffer.from([48+((b[i]-48+1)%10)]),0,1,start+i);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}return}
 if(op==='foreign-slots'){if(!/^[0-9a-f-]{36}$/.test(foreign))throw Error('foreign');let changed=0;
  for(const n of names){const file=path.join(root,n);const t=fs.readFileSync(file,'utf8').split('\n');
   if(t.length!==3||sha(t[0])!==t[1])continue;const body=JSON.parse(t[0]);body.prefix.scope.attemptId=foreign;
   const text=JSON.stringify(body);fs.writeFileSync(file,text+'\n'+sha(text)+'\n');changed++}
  if(changed!==2)throw Error('slots');return}
 if(op==='tear-newest'){const s=newest();const file=path.join(root,s.name);fs.truncateSync(file,Math.floor(s.bytes/2));return}
 if(op!=='probe')throw Error('op')}
const before=probe();edit();const after=probe();const text=JSON.stringify({before,after});
if(text.length>16384)process.exit(3);console.log(text);
`;

export const outputProgram = helpers + operations;
