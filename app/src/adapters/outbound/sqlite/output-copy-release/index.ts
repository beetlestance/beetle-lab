import { captureOutputRetirementReply, captureOutputRetirementRequest } from '@beetle/contracts/output-retirement';
import type { RetirementRequest } from '@beetle/contracts/output-retirement';
import type { SqlConnection } from '../connection.js';
import type { Run } from '@beetle/contracts/api';
import type { RunKey } from '../../../../ports/runs.js';
import type {
  OutputCopyRelease,
  OutputCopyReleaseKey,
  OutputCopyReleasePage,
  OutputCopyReleaseScan,
  OutputCopyReleaseWrite,
} from '../../../../ports/output-deletion-metadata.js';
import { copyReleaseId } from '../../../../domain/copy-release/index.js';
import { requireCleanupControl } from '../cleanup-control/index.js';
import { captureFacts } from '../output-deletion/facts.js';
import { retainedEvents } from '../output-deletion/retirement-request.js';
import { sha256 } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { AttemptIntegrityError } from '../attempt-set-aside/index.js';
import { storedUuid } from '../stored-values.js';
export { releasedDeletionId, agentDeletionId } from './rows.js';
type Runs = { get(key: RunKey): Run };

/**
 * Finalised, released performance originals with no deletion intent, no cleaned release, not set aside
 * (064), and no chart job still waiting for the agent's files (decision 073).
 */
const eligible = `e.execution_charged=0 AND e.event_pending=0
 AND (EXISTS(SELECT 1 FROM execution_output_finalizations f WHERE f.attempt_id=e.attempt_id)
  OR EXISTS(SELECT 1 FROM execution_output_absence_finalizations f WHERE f.attempt_id=e.attempt_id))
 AND EXISTS(SELECT 1 FROM execution_orders o WHERE o.attempt_id=e.attempt_id AND o.purpose='performance')
 AND EXISTS(SELECT 1 FROM backend_cleanup_controls c WHERE c.attempt_id=e.attempt_id)
 AND EXISTS(SELECT 1 FROM runs r WHERE r.id=e.run_id AND r.active_attempt_id=e.attempt_id)
 AND NOT EXISTS(SELECT 1 FROM output_deletion_intents d WHERE d.run_id=e.run_id)
 AND NOT EXISTS(SELECT 1 FROM output_copy_releases x WHERE x.attempt_id=e.attempt_id AND x.state='cleaned')
 AND NOT EXISTS(SELECT 1 FROM attempt_set_asides s WHERE s.attempt_id=e.attempt_id)
 AND NOT EXISTS(SELECT 1 FROM execution_stopped_chart_jobs j WHERE j.attempt_id=e.attempt_id AND j.state IN ('queued','running'))`;

function attemptOf(key: OutputCopyReleaseKey) {
  const { attemptId, runId, scope } = key;
  return { attemptId, runId, organizationId: scope.organizationId, workspaceId: scope.workspaceId };
}

/** Keyset page in attempt order; a full pass walks the execution records once. */
export function scanCopyReleases(db: SqlConnection, query: OutputCopyReleaseScan): OutputCopyReleasePage {
  const rows = db
    .prepare(
      `SELECT e.attempt_id,e.run_id,e.organization_id,e.workspace_id FROM execution_records e
  WHERE e.attempt_id>? AND ${eligible} ORDER BY e.attempt_id LIMIT ?`,
    )
    .all(query.after ?? '', query.limit);
  const items = rows.map((row) => ({
    scope: {
      kind: 'workspace' as const,
      organizationId: storedUuid(row.organization_id),
      workspaceId: storedUuid(row.workspace_id),
    },
    runId: storedUuid(row.run_id),
    attemptId: storedUuid(row.attempt_id),
  }));
  return { items, after: items.length === query.limit ? items.at(-1)!.attemptId : null };
}

/** The retirement request under the release ID, for the current finalised original only. */
function request(db: SqlConnection, runs: Runs, key: OutputCopyReleaseKey): RetirementRequest {
  const run = runs.get({ scope: key.scope, id: key.runId });
  if (run.activeAttemptId !== key.attemptId) throw new StorageError('conflict');
  if (db.prepare('SELECT 1 FROM output_deletion_intents WHERE run_id=?').get(key.runId))
    throw new StorageError('conflict');
  requireCleanupControl(db, {
    runId: key.runId,
    attemptId: key.attemptId,
    organizationId: key.scope.organizationId,
    workspaceId: key.scope.workspaceId,
  });
  const facts = captureFacts(db, runs, {
    request: { scope: key.scope, runId: key.runId, expectedRunVersion: run.version },
  });
  if (!facts.retirement) throw new StorageError('conflict');
  const { binding, closure } = facts.retirement;
  if (!retainedEvents(db, key.attemptId, key.runId, closure.finalAgentSeq))
    throw new AttemptIntegrityError(attemptOf(key), 'event_history_mismatch');
  return captureOutputRetirementRequest({
    version: 1,
    purpose: 'performance',
    ...binding.key.attempt,
    journalAuthority: binding.journalAuthority,
    runId: binding.key.runId,
    deletionId: copyReleaseId(key.attemptId, sha256),
    deletionVersion: 1,
    closure,
  });
}

function state(db: SqlConnection, key: OutputCopyReleaseKey, releaseId: string): 'pending' | 'cleaned' | null {
  const row = db.prepare('SELECT * FROM output_copy_releases WHERE attempt_id=?').get(key.attemptId);
  if (!row) return null;
  if (
    row.run_id !== key.runId ||
    row.organization_id !== key.scope.organizationId ||
    row.workspace_id !== key.scope.workspaceId ||
    row.release_id !== releaseId ||
    (row.state !== 'pending' && row.state !== 'cleaned')
  )
    throw new AttemptIntegrityError(attemptOf(key), 'copy_release_mismatch');
  return row.state;
}

/** Decision 064 clearance: the stored copy-release row, if any, against the Run, scope and release ID. */
export function requireCopyReleaseRow(db: SqlConnection, key: OutputCopyReleaseKey): void {
  state(db, key, copyReleaseId(key.attemptId, sha256));
}

/** Parent owns the immediate transaction. Records the release as pending before any request leaves. */
export function copyReleaseRequest(db: SqlConnection, runs: Runs, key: OutputCopyReleaseKey): RetirementRequest {
  const value = request(db, runs, key);
  if (state(db, key, value.deletionId) === null)
    db.prepare(
      `INSERT INTO output_copy_releases(attempt_id,run_id,organization_id,workspace_id,release_id,state)
  VALUES(?,?,?,?,?,'pending')`,
    ).run(key.attemptId, key.runId, key.scope.organizationId, key.scope.workspaceId, value.deletionId);
  return value;
}

/** Only an exact `cleaned` reply to the release request moves the row; replay is idempotent. */
export function recordCopyRelease(db: SqlConnection, runs: Runs, write: OutputCopyReleaseWrite): OutputCopyRelease {
  const expected = request(db, runs, write.key);
  let reply: ReturnType<typeof captureOutputRetirementReply>;
  try {
    reply = captureOutputRetirementReply(write.reply, expected, sha256);
  } catch {
    throw new StorageError('conflict');
  }
  if (reply.state !== 'cleaned') throw new StorageError('conflict');
  const current = state(db, write.key, expected.deletionId);
  if (current === null) throw new StorageError('conflict');
  if (current === 'pending')
    db.prepare("UPDATE output_copy_releases SET state='cleaned' WHERE attempt_id=? AND state='pending'").run(
      write.key.attemptId,
    );
  return { key: write.key, releaseId: expected.deletionId, state: 'cleaned' };
}
