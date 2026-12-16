import type { Insert } from './predicates.js';
import { usageAllowed } from './predicates.js';
import type { ReservationFrame, ExpiryFrame, ClockFrame, CompletionFrame } from './types.js';
import { enterFrame, frames, leaveFrame, registered, requireIdle, stepFrame } from './frames.js';
import { applyEpochAllowed, ownerWriteAllowed, progressAllowed, snapshotApplyFrameAllowed } from './apply.js';
export { commitWorkspaceRetentionApply } from './apply.js';
import {
  admitRetention,
  completionAllowed,
  removalAllowed,
  reservationInsertAllowed,
  storageCounterAllowed,
} from './checks.js';
import type { Completion, Removal } from './checks.js';
import { prepareRetentionCompletion } from '../retention-progress/facts.js';
import type { RetentionStatusKey } from '../../../../ports/retention.js';
import type { Run } from '@beetle/contracts/api';
import type { RunKey } from '../../../../ports/runs.js';
import type { SqlConnection } from '../connection.js';
import { guardState } from '../guard-state/index.js';
import { prepareReservation, requireFact } from '../retention-accounting/facts.js';
import type { RemovalReason } from '../retention-accounting/expiry.js';
import { prepareClock, prepareExpiry } from '../retention-accounting/expiry.js';
function insertAllowed(db: SqlConnection, input: Insert): number {
  const f = frames.get(db);
  return f?.kind === 'reserve' ? reservationInsertAllowed(f, input) : 0;
}
function counterAllowed(db: SqlConnection, kind: unknown, before: unknown, after: unknown): number {
  const f = frames.get(db);
  if (!f || f.kind === 'apply' || f.kind === 'completion') return 0;
  if (kind === 'usage') return usageAllowed(f, before, after);
  return kind === 'storage' ? storageCounterAllowed(f, before, after) : 0;
}
function deleteAllowed(db: SqlConnection, input: Removal): number {
  const f = frames.get(db);
  return f?.kind === 'expiry' ? removalAllowed(f, input) : 0;
}
function snapshotCompletionAllowed(db: SqlConnection, input: Completion): number {
  const f = frames.get(db);
  return f?.kind === 'completion' ? completionAllowed(f, input) : 0;
}
/** SQL can inspect exact writes but cannot create a reservation frame. */
export function registerRetentionAccounting(db: SqlConnection): void {
  if (registered.has(db)) return;
  db.function('retention_metadata_active', { deterministic: false }, () =>
    guardState(db).flag('retention') === null ? 0 : 1,
  );
  db.function('retention_insert_allowed', { deterministic: false }, (kind, organization, workspace, id, body) =>
    insertAllowed(db, { kind, organization, workspace, id, body }),
  );
  db.function('retention_delete_allowed', { deterministic: false }, (kind, id, body, binding) =>
    deleteAllowed(db, { kind, id, body, binding }),
  );
  db.function('retention_owner_write_allowed', { deterministic: false }, (kind, binding, body) =>
    ownerWriteAllowed(db, kind, binding, body),
  );
  db.function('retention_apply_epoch', { deterministic: false }, (organization, workspace, before, after) =>
    applyEpochAllowed(db, { organization, workspace, before, after }),
  );
  db.function('retention_progress_insert', { deterministic: false }, (binding, body) =>
    progressAllowed(db, binding, body),
  );
  db.function('retention_snapshot_apply', { deterministic: false }, (id, body, applied) =>
    snapshotApplyFrameAllowed(db, { id, body, applied }),
  );
  db.function('retention_complete_snapshot', { deterministic: false }, (id, body, applied, completedAt) =>
    snapshotCompletionAllowed(db, { id, body, applied, completedAt }),
  );
  db.function('retention_counter_allowed', { deterministic: false }, (kind, before, after) =>
    counterAllowed(db, kind, before, after),
  );
  registered.add(db);
}
function insertReservation(db: SqlConnection, f: ReservationFrame): void {
  const { prepared } = f;
  const s = prepared.snapshot;
  const { organizationId, workspaceId } = s.scope;
  if (prepared.newEpoch) {
    admitRetention.epochInsert(f, organizationId, workspaceId);
    requireFact(
      db
        .prepare(
          'INSERT INTO retention_workspace_epochs(workspace_id,organization_id,epoch,charged_bytes) VALUES(?,?,1,512)',
        )
        .run(workspaceId, organizationId).changes === 1,
    );
  }
  stepFrame(db, f, 'snapshot');
  admitRetention.snapshotInsert(f, organizationId, workspaceId, s.id, prepared.body);
  requireFact(
    db
      .prepare(
        `INSERT INTO retention_snapshots(id,organization_id,workspace_id,request_id,intent_digest,captured_at,expires_at,epoch,body_json,state,charged_bytes)
   VALUES(?,?,?,?,?,?,?,?,?,'preview',131072)`,
      )
      .run(
        s.id,
        organizationId,
        workspaceId,
        s.requestId,
        s.intentDigest,
        s.capturedAt,
        s.expiresAt,
        s.epoch,
        prepared.body,
      ).changes === 1,
  );
}
/** Fixed synchronous reservation only. Caller owns the immediate transaction/rollback. */
export function commitRetentionReservation(db: SqlConnection, input: unknown, now: number) {
  requireIdle(db);
  const prepared = prepareReservation(db, input, now);
  const f: ReservationFrame = { kind: 'reserve', prepared, phase: 'epoch' };
  enterFrame(db, f);
  try {
    insertReservation(db, f);
    writeCounters(db, f);
    requireFact(
      db.prepare('SELECT charged_bytes FROM installation_storage_usage WHERE id=1').get()?.charged_bytes ===
        prepared.usage[1],
    );
    return prepared.snapshot;
  } finally {
    leaveFrame(db);
  }
}
function writeCounters(db: SqlConnection, f: ReservationFrame | ExpiryFrame | ClockFrame): void {
  if (f.kind !== 'clock') {
    stepFrame(db, f, 'usage');
    const [before, after] = f.prepared.usage;
    admitRetention.usage(f, before, after);
    requireFact(
      db
        .prepare('UPDATE installation_storage_usage SET charged_bytes=? WHERE id=1 AND charged_bytes=?')
        .run(after, before).changes === 1,
    );
  }
  stepFrame(db, f, 'storage');
  const a = f.prepared.after;
  const b = f.prepared.before;
  admitRetention.storage(f, b, a);
  requireFact(
    db
      .prepare(
        'UPDATE retention_storage SET epoch_count=?,snapshot_count=?,charged_bytes=?,clock_ms=? WHERE id=1 AND epoch_count=? AND snapshot_count=? AND charged_bytes=? AND clock_ms=?',
      )
      .run(
        a.epoch_count,
        a.snapshot_count,
        a.charged_bytes,
        a.clock_ms,
        b.epoch_count,
        b.snapshot_count,
        b.charged_bytes,
        b.clock_ms,
      ).changes === 1,
  );
}
/** Observed maintenance time commits even when no page is old enough; caller owns transaction. */
export function commitRetentionClock(db: SqlConnection, now: number): number {
  requireIdle(db);
  const prepared = prepareClock(db, now);
  if (prepared.after.clock_ms === prepared.before.clock_ms) return prepared.after.clock_ms;
  const f: ClockFrame = { kind: 'clock', prepared, phase: 'storage' };
  enterFrame(db, f);
  try {
    writeCounters(db, f);
    return prepared.after.clock_ms;
  } finally {
    leaveFrame(db);
  }
}
/** Expire only an exact, unapplied preview. Applied pages always remain protected here. */
function removeRetentionPage(db: SqlConnection, id: string, now: number, reason: RemovalReason): boolean {
  requireIdle(db);
  const prepared = prepareExpiry(db, id, now, reason);
  if (!prepared) return false;
  const f: ExpiryFrame = { kind: 'expiry', prepared, phase: 'progress_delete' };
  const snapshotId = prepared.snapshot.id;
  enterFrame(db, f);
  try {
    admitRetention.progressDelete(f, snapshotId);
    requireFact(
      db.prepare('DELETE FROM retention_progress WHERE snapshot_id=?').run(snapshotId).changes ===
        prepared.progress.size,
    );
    stepFrame(db, f, 'delete');
    admitRetention.snapshotDelete(f, snapshotId);
    requireFact(db.prepare('DELETE FROM retention_snapshots WHERE id=?').run(snapshotId).changes === 1);
    requireFact(!db.prepare('SELECT 1 FROM retention_snapshots WHERE id=?').get(snapshotId));
    writeCounters(db, f);
    return true;
  } finally {
    leaveFrame(db);
  }
}

export function commitRetentionExpiry(db: SqlConnection, id: string, now: number): boolean {
  return removeRetentionPage(db, id, now, 'expiry');
}
/** Explicit continuation may consume an empty preview; it never drops candidate/work membership. */
export function commitRetentionHandoff(db: SqlConnection, id: string, now: number): void {
  requireFact(removeRetentionPage(db, id, now, 'handoff'));
}

/** Derive every member from permanent settlement, then record first observation once. */
export function observeRetentionCompletion(
  db: SqlConnection,
  runs: { get(key: RunKey): Run },
  key: RetentionStatusKey,
  now: number,
) {
  requireIdle(db);
  const prepared = prepareRetentionCompletion(db, runs, key, now);
  if (!prepared.ready) return prepared;
  const f: CompletionFrame = { kind: 'completion', prepared, phase: 'complete' };
  enterFrame(db, f);
  try {
    admitRetention.completion(f, prepared.snapshot.id, prepared.completedAt);
    requireFact(
      db
        .prepare(
          "UPDATE retention_snapshots SET state='completed',completed_at=? WHERE id=? AND state='applied' AND completed_at IS NULL",
        )
        .run(prepared.completedAt, prepared.snapshot.id).changes === 1,
    );
    const stored = db
      .prepare('SELECT state,completed_at FROM retention_snapshots WHERE id=?')
      .get(prepared.snapshot.id);
    requireFact(stored?.state === 'completed' && stored.completed_at === prepared.completedAt);
    return prepared;
  } finally {
    leaveFrame(db);
  }
}

/** Explicit acknowledgement drops only an unapplied preview or fully proved completed page. */
export function commitRetentionDiscard(db: SqlConnection, id: string, now: number): void {
  requireFact(removeRetentionPage(db, id, now, 'discard'));
}
