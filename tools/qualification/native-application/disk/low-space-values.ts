import assert from 'node:assert/strict';

const MiB = 1_048_576;
/**
 * Decision 053 sizes for the low-space case: a 1 GiB ext4 device, a 128 MiB pool reserve so the two
 * tiers stay apart (reserve tier at or below 384 MiB free, floor at or below 256 MiB), and fill
 * targets well inside each tier so filesystem rounding cannot cross a line.
 */
export const lowSpace = Object.freeze({
  imageBytes: 1024 * MiB,
  reserveBytes: 128 * MiB,
  floorBytes: 256 * MiB,
  reserveTargetBytes: 320 * MiB,
  floorTargetBytes: 192 * MiB,
  /** The backend samples every 5 s; a tier must show within this. */
  settleMs: 30_000,
});
export type Tier = 'reserve' | 'floor' | null;

/** The product rule, restated independently so the harness checks the backend rather than trusting it. */
export function expectedTier(availableBytes: number, reserveBytes = lowSpace.reserveBytes): Tier {
  assert(Number.isSafeInteger(availableBytes) && availableBytes >= 0);
  if (availableBytes <= lowSpace.floorBytes) return 'floor';
  return availableBytes <= reserveBytes + lowSpace.floorBytes ? 'reserve' : null;
}

/** What one round of public reads saw. */
export interface TierView {
  readonly storageLow: Tier;
  readonly capacityReason: string | null;
  readonly readyStatus: number;
  readonly readyReason: string | null;
  readonly healthStatus: number;
}
/**
 * The backend-only installation has no agent, so with room the capacity reason is
 * `agent_unavailable` and readiness is ready; in a tier both say `storage_low`, and `/healthz`
 * stays 200 throughout.
 */
export function tierViewMatches(view: TierView, tier: Tier): boolean {
  const low = tier !== null;
  return (
    view.storageLow === tier &&
    view.capacityReason === (low ? 'storage_low' : 'agent_unavailable') &&
    view.readyStatus === (low ? 503 : 200) &&
    view.readyReason === (low ? 'storage_low' : null) &&
    view.healthStatus === 200
  );
}

/** One refusal check: the operation, the status code and the error code seen. */
export interface Attempt {
  readonly status: number;
  readonly code: string | null;
}
export function refusedForSpace(attempt: Attempt): boolean {
  return attempt.status === 503 && attempt.code === 'capacity_unavailable';
}
export function admitted(attempt: Attempt): boolean {
  return attempt.status >= 200 && attempt.status < 300;
}

/** A Node program run in a helper container: write or remove a filler until free space reaches a target. */
export const fillerProgram = `
const f=require('node:fs');
const [home,action,target]=process.argv.slice(1),path=home+'/qualification-filler';
const space=()=>{const s=f.statfsSync(home,{bigint:true});return Number(s.bavail*(s.frsize>0n?s.frsize:s.bsize));};
if(action==='fill'){
 const goal=Number(target),fd=f.openSync(path,'a',0o600),block=Buffer.alloc(1048576,0x61);let written=0;
 try{while(space()>goal&&written<2147483648){written+=f.writeSync(fd,block);f.fsyncSync(fd);}}
 finally{f.closeSync(fd);}
 console.log(JSON.stringify({writtenBytes:written,availableBytes:space()}));
}else{
 if(action!=='free')process.exit(2);
 const s=f.lstatSync(path);if(!s.isFile()||s.nlink!==1)process.exit(3);
 f.unlinkSync(path);console.log(JSON.stringify({freed:true,availableBytes:space()}));
}`;
export function fillerResult(text: string): { availableBytes: number } {
  const value: unknown = JSON.parse(text);
  assert(value !== null && typeof value === 'object' && 'availableBytes' in value);
  const available = value.availableBytes;
  assert(typeof available === 'number' && Number.isSafeInteger(available) && available >= 0);
  return { availableBytes: available };
}
