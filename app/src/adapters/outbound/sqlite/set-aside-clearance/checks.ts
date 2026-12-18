import type { Run } from '@beetle/contracts/api';
import type { SqlConnection } from '../connection.js';
import type { RunKey } from '../../../../ports/runs.js';
import { AttemptIntegrityError } from '../attempt-set-aside/index.js';
import type { SetAsideAttempt } from '../attempt-set-aside/index.js';
import { requireCopyReleaseRow } from '../output-copy-release/index.js';
import { captureFacts } from '../output-deletion/facts.js';
import type { DeletionFacts } from '../output-deletion/facts.js';
import { retainedEvents, retirementRequest } from '../output-deletion/retirement-request.js';
import { intentKey, summary } from '../output-deletion/rows.js';

type Runs = { get(key: RunKey): Run };

/**
 * Re-runs, for the Run's active attempt, every per-attempt check a lane sets attempts aside on:
 * deletion facts with the full stopped history (output or absence proof, charge), the retained
 * events against the cursor and closure, the copy-release row against the Run and release ID, and
 * a deletion intent against those facts and, once its files are absent, its file receipts. The
 * caller has removed the marker inside its transaction, so these are the lanes' own reads; a
 * failure raises `AttemptIntegrityError` with the reason, any other refusal its storage code.
 */
export function recheckSetAside(db: SqlConnection, runs: Runs, run: Run): void {
  const request = { scope: run.scope, runId: run.id, expectedRunVersion: run.version };
  const facts = captureFacts(db, runs, { request, verifyHistory: true });
  const attempt: SetAsideAttempt = {
    attemptId: run.activeAttemptId,
    runId: run.id,
    organizationId: run.scope.organizationId,
    workspaceId: run.scope.workspaceId,
  };
  if (facts.retirement) {
    const end = facts.retirement.closure.finalAgentSeq;
    if (!retainedEvents(db, attempt.attemptId, attempt.runId, end))
      throw new AttemptIntegrityError(attempt, 'event_history_mismatch');
  }
  requireCopyReleaseRow(db, { scope: run.scope, runId: run.id, attemptId: run.activeAttemptId });
  requireDeletionIntent(db, runs, facts, attempt);
}

function requireDeletionIntent(db: SqlConnection, runs: Runs, facts: DeletionFacts, attempt: SetAsideAttempt): void {
  const row = db.prepare('SELECT * FROM output_deletion_intents WHERE run_id=?').get(attempt.runId);
  if (!row) return;
  const key = intentKey(row);
  const progress = summary(db, key);
  if (
    progress.kind !== facts.kind ||
    row.attempt_id !== attempt.attemptId ||
    (row.closure_digest ?? null) !== facts.closureDigest ||
    (progress.kind !== 'unsent' && facts.versions.length !== progress.fileCount)
  )
    throw new AttemptIntegrityError(attempt, 'deletion_mismatch');
  // Once the files are absent, retirement's own request also checks every file receipt.
  if (progress.kind !== 'unsent' && progress.stage === 'files_absent') retirementRequest(db, runs, key);
}
