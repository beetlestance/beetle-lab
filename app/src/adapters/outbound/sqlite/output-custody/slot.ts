import type { Artifact } from '@beetle/contracts';
import type { OutputArtifactState } from '../../../../ports/output-custody.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { closed, natural } from './values.js';
export interface Slot {
  v: number;
  t: string;
  o: number;
  p: OutputArtifactState['phase'];
  i: string | null;
  w: string | null;
  /** Damaged copies so far; the key is absent while there is none. */
  f?: number;
}
/** Custody that will not change again: published, or given up as damaged with no bytes kept. */
export function settledArtifact(artifact: OutputArtifactState): boolean {
  if (artifact.writer !== null) return false;
  if (artifact.phase === 'damaged') return true;
  return artifact.phase === 'published' && artifact.identity !== null && artifact.offset === artifact.bytes;
}
export function digest(input: unknown): input is string {
  return typeof input === 'string' && /^[a-f0-9]{64}$/.test(input);
}
export function writer(input: unknown): void {
  requireRule(
    typeof input === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input),
  );
}
export function decodeSlot(input: unknown, bytes: number): Slot {
  const slot = input as Slot;
  closed(slot, optional(input, ['v', 't', 'o', 'p', 'i', 'w'], 'f'));
  natural(slot.v);
  requireRule(slot.v > 0);
  natural(slot.o);
  requireRule(slot.o <= bytes);
  writer(slot.t);
  requireRule(['transferring', 'publishing', 'published', 'damaged'].includes(slot.p));
  damageRules(slot);
  if (slot.i !== null) requireRule(digest(slot.i));
  if (slot.w !== null) writer(slot.w);
  requireRule(slot.i !== null || slot.o === 0);
  phaseRules(slot, bytes);
  return slot;
}
function damageRules(slot: Slot): void {
  if (slot.f !== undefined) natural(slot.f);
  requireRule(slot.f !== 0);
  if (slot.p === 'damaged') requireRule(slot.f !== undefined && slot.i === null && slot.w === null);
}
function phaseRules(slot: Slot, bytes: number): void {
  if (slot.p === 'publishing' || slot.p === 'published') requireRule(slot.i !== null && slot.o === bytes);
  if (slot.p === 'publishing') requireRule(slot.w !== null);
  if (slot.p === 'published') requireRule(slot.w === null);
}
export function artifactSlot(value: OutputArtifactState): Slot {
  const slot = {
    v: value.version,
    t: value.token,
    o: value.offset,
    p: value.phase,
    i: value.identity,
    w: value.writer,
  };
  return decodeSlot(value.failures === undefined ? slot : { ...slot, f: value.failures }, value.bytes);
}
function optional(input: unknown, keys: readonly string[], key: string): readonly string[] {
  return input !== null && typeof input === 'object' && Object.hasOwn(input, key) ? [...keys, key] : keys;
}
export function decodeArtifact(input: unknown): OutputArtifactState {
  const value = input as OutputArtifactState;
  const keys = [
    'ordinal',
    'artifactId',
    'token',
    'bytes',
    'sha256',
    'offset',
    'phase',
    'identity',
    'writer',
    'version',
  ];
  closed(value, optional(input, keys, 'failures'));
  natural(value.ordinal);
  requireRule(value.ordinal <= 127);
  requireRule(typeof value.artifactId === 'string' && Buffer.byteLength(value.artifactId) <= 128);
  natural(value.bytes);
  requireRule(digest(value.sha256));
  artifactSlot(value);
  return value;
}
export function deriveArtifact(ordinal: number, artifact: Artifact, slot: Slot): OutputArtifactState {
  return {
    ordinal,
    artifactId: artifact.artifactId,
    bytes: artifact.bytes,
    sha256: artifact.sha256,
    token: slot.t,
    offset: slot.o,
    phase: slot.p,
    identity: slot.i,
    writer: slot.w,
    version: slot.v,
    ...(slot.f === undefined ? {} : { failures: slot.f }),
  };
}
