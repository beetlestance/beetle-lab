import type { SqlConnection } from '../connection.js';
import type { Run } from '@beetle/contracts/api';
import type { RunKey } from '../../../../ports/runs.js';
import { prepareRetentionApply } from '../retention-apply/facts.js';
import type { captureApplyCommand } from '../retention-apply/values.js';
import { recheckApplyChildren, verifyAppliedChildren, verifyApplyTotals } from '../retention-apply/verify.js';
import { applyRows, writeFiles, writeIntents, writeProgress, writeReceipts } from '../retention-apply/write.js';
import { requireFact } from '../retention-accounting/facts.js';
import { admitRetention, ownerRowAllowed, progressRowAllowed, snapshotApplyAllowed } from './checks.js';
import { enterFrame, frames, leaveFrame, requireIdle, stepFrame } from './frames.js';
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
/** Intents, then files, then receipts: each phase admits its prepared rows once, in page order. */
export function ownerWriteAllowed(db: SqlConnection, kind: unknown, binding: unknown, body: unknown): number {
  const f = frames.get(db);
  if (f?.kind !== 'apply') return 0;
  return admit(f, ownerRowAllowed(f, kind, f.admitted, binding, body));
}
export interface EpochChange {
  readonly organization: unknown;
  readonly workspace: unknown;
  readonly before: unknown;
  readonly after: unknown;
}
/**
 * Each admitted intent advances the epoch exactly once, right after its own insert. The update is
 * made by the `retention_deletion_insert` trigger, not the executor, so there is no pre-write check:
 * `verifyApplyTotals` reads the final epoch back instead.
 */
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
  const f = frames.get(db);
  if (f?.kind !== 'apply') return 0;
  return admit(f, progressRowAllowed(f, f.admitted, binding, body));
}
export function snapshotApplyFrameAllowed(
  db: SqlConnection,
  input: { readonly id: unknown; readonly body: unknown; readonly applied: unknown },
): number {
  const f = frames.get(db);
  return f?.kind === 'apply' && snapshotApplyAllowed(f, input.id, input.body, input.applied) ? 1 : 0;
}
function phase(db: SqlConnection, f: ApplyFrame, next: ApplyFrame['phase'], completed: number): void {
  requireFact(f.admitted === completed);
  stepFrame(db, f, next);
  f.admitted = 0;
}
type Prepared = ReturnType<typeof prepareRetentionApply>;
const postgres = (db: SqlConnection) => (db as { readonly dialect?: unknown }).dialect === 'postgres';
/**
 * SQLite's owner and progress triggers count each row they admit. PostgreSQL's triggers admit by
 * the frame's phase alone and call no JavaScript (plan P7), so there the executor counts the
 * rows it has just checked and written.
 */
function counted(db: SqlConnection, f: ApplyFrame, rows: number): void {
  if (postgres(db)) f.admitted += rows;
}
/** Owner rows: each is checked against the frame before its multi-row INSERT runs. */
function writeOwners(db: SqlConnection, f: ApplyFrame, p: Prepared): void {
  const count = p.children.length;
  const intents = applyRows.intents(p);
  admitRetention.owners(f, 'intent', intents);
  writeIntents(db, intents);
  counted(db, f, intents.length);
  phase(db, f, 'files', count);
  const files = applyRows.files(p);
  admitRetention.owners(f, 'file', files);
  writeFiles(db, files);
  counted(db, f, files.length);
  phase(db, f, 'receipts', p.files.length);
  const receipts = applyRows.receipts(p);
  admitRetention.owners(f, 'receipt', receipts);
  writeReceipts(db, receipts);
  counted(db, f, receipts.length);
  requireFact(f.admitted === count);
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
  enterFrame(db, f);
  try {
    writeOwners(db, f, prepared);
    recheckApplyChildren(db, prepared);
    verifyAppliedChildren(db, prepared);
    verifyApplyTotals(db, prepared);
    phase(db, f, 'progress', count);
    const progress = applyRows.progress(prepared);
    admitRetention.progress(f, progress);
    writeProgress(db, progress);
    counted(db, f, progress.length);
    phase(db, f, 'applied', count);
    admitRetention.snapshotApply(f, prepared.snapshot.id, prepared.applyBody);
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
    leaveFrame(db);
  }
}
