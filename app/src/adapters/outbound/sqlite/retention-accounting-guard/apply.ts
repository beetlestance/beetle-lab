import type { SqlConnection } from '../connection.js';
import type { Run } from '@beetle/contracts/api';
import type { RunKey } from '../../../../ports/runs.js';
import { prepareRetentionApply } from '../retention-apply/facts.js';
import type { captureApplyCommand } from '../retention-apply/values.js';
import { childWriteAllowed } from '../retention-apply/authorize.js';
import { recheckApplyChildren, verifyAppliedChildren, verifyApplyTotals } from '../retention-apply/verify.js';
import { writeFiles, writeIntents, writeProgress, writeReceipts } from '../retention-apply/write.js';
import { requireFact } from '../retention-accounting/facts.js';
import { frames, requireIdle } from './frames.js';
import type { ApplyFrame } from './types.js';

function applyFrame(db: SqlConnection, phase: ApplyFrame['phase']): ApplyFrame | null {
  const f = frames.get(db);
  return f?.kind === 'apply' && f.phase === phase ? f : null;
}
/** Admits one write only if it is exactly the next prepared write of the current phase. */
function admit(f: ApplyFrame, allowed: boolean): number {
  if (!allowed) return 0;
  f.admitted++;
  return 1;
}
/** The phase each owner write kind belongs to. */
const writePhase: Record<string, ApplyFrame['phase']> = { intent: 'intents', file: 'files', receipt: 'receipts' };
/** Whether this write is exactly the next prepared write of the frame's current phase. */
function expectedWrite(f: ApplyFrame, kind: string, binding: unknown, body: unknown): boolean {
  const p = f.prepared;
  if (kind === 'file') {
    const file = p.files[f.admitted];
    return !!file && binding === file.binding && body === null;
  }
  const child = p.children[f.admitted];
  return !!child && childWriteAllowed(child, kind, binding, body) === 1;
}
/** Intents, then files, then receipts: each phase admits its prepared rows once, in page order. */
export function ownerWriteAllowed(db: SqlConnection, kind: unknown, binding: unknown, body: unknown): number {
  const f = frames.get(db);
  if (f?.kind !== 'apply' || typeof kind !== 'string' || writePhase[kind] !== f.phase) return 0;
  return admit(f, expectedWrite(f, kind, binding, body));
}
export interface EpochChange {
  readonly organization: unknown;
  readonly workspace: unknown;
  readonly before: unknown;
  readonly after: unknown;
}
/** Each admitted intent advances the epoch exactly once, right after its own insert. */
export function applyEpochAllowed(db: SqlConnection, input: EpochChange): number {
  const f = applyFrame(db, 'intents');
  if (!f || f.admitted < 1) return 0;
  const p = f.prepared;
  return input.organization === p.snapshot.scope.organizationId &&
    input.workspace === p.snapshot.scope.workspaceId &&
    input.before === p.snapshot.epoch + f.admitted - 1 &&
    input.after === p.snapshot.epoch + f.admitted
    ? 1
    : 0;
}
export function progressAllowed(db: SqlConnection, binding: unknown, body: unknown): number {
  const f = applyFrame(db, 'progress');
  if (!f) return 0;
  const p = f.prepared;
  const child = p.children[f.admitted];
  if (!child) return 0;
  const expected = JSON.stringify([
    p.snapshot.id,
    f.admitted,
    child.original.runId,
    child.command.id,
    child.summary.requestId,
  ]);
  return admit(f, binding === expected && body === child.progress);
}
export function snapshotApplyAllowed(
  db: SqlConnection,
  input: { readonly id: unknown; readonly body: unknown; readonly applied: unknown },
): number {
  const f = applyFrame(db, 'applied');
  if (!f) return 0;
  return input.id === f.prepared.snapshot.id &&
    input.body === f.prepared.snapshotBody &&
    input.applied === f.prepared.applyBody
    ? 1
    : 0;
}
function phase(f: ApplyFrame, next: ApplyFrame['phase'], completed: number): void {
  requireFact(f.admitted === completed);
  f.phase = next;
  f.admitted = 0;
}
/**
 * Fixed closed executor: no caller mutation callback, native operation or intermediate commit.
 * Every child is prepared (set-based) before any write; the writes are multi-row INSERTs that
 * the owner triggers still check row by row; Begin's checks and every written row are then
 * verified set-based before progress and the applied state are recorded.
 */
export function commitWorkspaceRetentionApply(
  db: SqlConnection,
  runs: { get(key: RunKey): Run },
  command: ReturnType<typeof captureApplyCommand>,
) {
  requireIdle(db);
  const prepared = prepareRetentionApply(db, runs, command);
  const count = prepared.children.length;
  const f: ApplyFrame = { kind: 'apply', prepared, phase: 'intents', admitted: 0 };
  frames.set(db, f);
  try {
    writeIntents(db, prepared);
    phase(f, 'files', count);
    writeFiles(db, prepared);
    phase(f, 'receipts', prepared.files.length);
    writeReceipts(db, prepared);
    requireFact(f.admitted === count);
    recheckApplyChildren(db, prepared);
    verifyAppliedChildren(db, prepared);
    verifyApplyTotals(db, prepared);
    phase(f, 'progress', count);
    writeProgress(db, prepared);
    phase(f, 'applied', count);
    requireFact(
      db
        .prepare(
          "UPDATE retention_snapshots SET state='applied',apply_json=? WHERE id=? AND state='preview' AND apply_json IS NULL",
        )
        .run(prepared.applyBody, prepared.snapshot.id).changes === 1,
    );
    verifyApplyTotals(db, prepared);
    return prepared.applied.receipt;
  } finally {
    frames.delete(db);
  }
}
