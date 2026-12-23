import type { OutputArtifactState } from '../../../../ports/output-custody.js';
import type { OutputFileReceipt } from '../../../../ports/output-bytes.js';
import { StorageError } from '../protocol.js';
import { OUTPUT_COPY_LIMIT } from '../../../../ports/output-artifacts.js';
import { artifactSlot } from '../output-custody/slot.js';
import type { Slot } from '../output-custody/slot.js';
type Claim = { writerId: string; expectedVersion: number };
type Progress = Claim & { receipt: OutputFileReceipt };
export type ArtifactTransition =
  | { kind: 'outputClaimArtifact'; request: Claim }
  | { kind: 'outputBeginPublication'; request: Claim }
  | { kind: 'outputRecordDamage'; request: Claim }
  | { kind: 'outputRecordProgress'; request: Progress }
  | { kind: 'outputRecordPublication'; request: Progress };
function conflict(condition: boolean): void {
  if (!condition) throw new StorageError('conflict');
}
function transition(operation: ArtifactTransition, current: OutputArtifactState): Slot {
  const request = operation.request;
  const next = artifactSlot(current);
  conflict(request.expectedVersion <= current.version);
  if (operation.kind === 'outputClaimArtifact') {
    if (!claim(request.writerId, current, next)) return next;
  } else if (operation.kind === 'outputRecordPublication') {
    const receipt = operation.request.receipt;
    conflict(receipt.token === current.token && receipt.offset === current.bytes);
    if (current.phase === 'published') {
      conflict(current.identity === receipt.identity && current.offset === receipt.offset);
      return next;
    }
    conflict(current.writer === request.writerId && current.phase === 'publishing');
    next.p = 'published';
    next.w = null;
    next.i = receipt.identity;
  } else if (operation.kind === 'outputRecordDamage') {
    damage(request.writerId, current, next);
  } else {
    conflict(current.writer === request.writerId);
    return transferTransition(operation, current, next);
  }
  return changed(request.expectedVersion, current.version, next);
}
/** False when there is nothing to change: already published, or already this writer's. */
function claim(writerId: string, current: OutputArtifactState, next: Slot): boolean {
  if (current.phase === 'published' || current.writer === writerId) return false;
  conflict(current.phase === 'transferring' && current.writer === null);
  next.w = writerId;
  return true;
}
/** Back to the first byte with the copy counted; the last allowed copy ends the artifact as `damaged`. */
function damage(writerId: string, current: OutputArtifactState, next: Slot): void {
  conflict(current.writer === writerId && (current.phase === 'transferring' || current.phase === 'publishing'));
  next.f = (current.failures ?? 0) + 1;
  next.p = next.f < OUTPUT_COPY_LIMIT ? 'transferring' : 'damaged';
  next.o = 0;
  next.i = null;
  next.w = null;
}
function transferTransition(
  operation: Extract<ArtifactTransition, { kind: 'outputBeginPublication' | 'outputRecordProgress' }>,
  current: OutputArtifactState,
  next: Slot,
): Slot {
  if (operation.kind === 'outputBeginPublication') {
    if (current.phase === 'publishing') return next;
    conflict(current.phase === 'transferring' && current.offset === current.bytes && current.identity !== null);
    next.p = 'publishing';
  } else {
    const receipt = operation.request.receipt;
    conflict(receipt.token === current.token && receipt.offset <= current.bytes);
    conflict(current.identity === null || current.identity === receipt.identity);
    if (current.identity === receipt.identity && current.offset >= receipt.offset) return next;
    conflict(current.phase === 'transferring');
    next.o = receipt.offset;
    next.i = receipt.identity;
  }
  return changed(operation.request.expectedVersion, current.version, next);
}
function changed(expected: number, version: number, next: Slot): Slot {
  conflict(expected === version && version < Number.MAX_SAFE_INTEGER);
  next.v = version + 1;
  return next;
}
export function transitionArtifact(operation: ArtifactTransition, current: OutputArtifactState): OutputArtifactState {
  const next = transition(operation, current);
  const failures = next.f === undefined ? {} : { failures: next.f };
  return { ...current, ...failures, version: next.v, writer: next.w, phase: next.p, offset: next.o, identity: next.i };
}
