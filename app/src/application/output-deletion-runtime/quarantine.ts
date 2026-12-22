import { OutputByteError } from '../../ports/output-bytes.js';

const LIMIT = 1024;
/** File refusals that concern one recorded file and leave it in place; any other failure stays fatal. */
const FILE_REFUSALS = new Set(['integrity', 'custody_missing']);
export type QuarantineLane = 'files' | 'retirement' | 'settlement';
export interface QuarantinedDeletion {
  readonly id: string;
  readonly runId: string;
}

/**
 * A deletion whose own file or settlement is refused is set aside for the rest of this start,
 * so one bad item cannot stop the other deletions, delivery and capacity. It keeps its phase,
 * debt and files; the next start retries it. Bounded: past the limit the refusal is fatal again.
 */
export class Quarantine {
  private readonly ids = new Set<string>();
  /** Deletions set aside because metadata set their attempt aside, with their Run (decision 064). */
  private readonly setAside = new Map<string, string>();
  has(id: string): boolean {
    return this.ids.has(id);
  }
  /** The owner cleared the Run's marker: its set-aside deletions are offered again; file refusals stay. */
  releaseSetAside(runId: string): void {
    const run = runId.toLowerCase();
    for (const [id, owner] of this.setAside)
      if (owner === run) {
        this.setAside.delete(id);
        this.ids.delete(id);
      }
  }
  /** True when the refusal is item-scoped and the deletion was set aside; false keeps it fatal. */
  admit(lane: QuarantineLane, deletion: QuarantinedDeletion, error: unknown): boolean {
    const code = ownCode(error);
    if (!itemRefusal(lane, error, code) || this.ids.size >= LIMIT) return false;
    this.ids.add(deletion.id);
    if (lane !== 'files' && setAsideRefusal(error)) this.setAside.set(deletion.id, deletion.runId.toLowerCase());
    const line = {
      component: 'backend',
      event: 'deletion_set_aside',
      lane,
      deletionId: deletion.id,
      runId: deletion.runId,
      code,
    };
    process.stderr.write(`${JSON.stringify(line)}\n`);
    return true;
  }
}

/** Metadata set the attempt aside (decision 064): an item refusal in every metadata lane. */
export function setAsideRefusal(error: unknown): boolean {
  return ownCode(error) === 'attempt_set_aside';
}
/** A native file job refused this one file; its job still settles normally. */
export function fileRefusal(error: unknown): boolean {
  const code = ownCode(error);
  return error instanceof OutputByteError && code !== undefined && FILE_REFUSALS.has(code);
}
function itemRefusal(lane: QuarantineLane, error: unknown, code: string | undefined): boolean {
  if (lane === 'files') return fileRefusal(error);
  // Decision 064: metadata set the deletion's attempt aside; later scans skip it.
  if (setAsideRefusal(error)) return true;
  // A statement the store could not run (decision 044's `internal`) fails this item, not the backend.
  if (code === 'internal') return true;
  // Settlement rolls back a refused purge; a failed rollback poisons the store as `unavailable`.
  return lane === 'settlement' && code === 'conflict';
}
function ownCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = Object.getOwnPropertyDescriptor(error, 'code')?.value as unknown;
  return typeof code === 'string' ? code.slice(0, 64) : undefined;
}
