import { requireCleanupControl } from '../cleanup-control/index.js';
import { captureOutputRetirementRequest } from '@beetle/contracts/output-retirement';
import type { RetirementRequest as OutputRetirementRequest } from '@beetle/contracts/output-retirement';
import type { SqlConnection } from '../connection.js';
import type { Run } from '@beetle/contracts/api';
import type { RunKey } from '../../../../ports/runs.js';
import type { OutputDeletionKey } from '../../../../ports/output-deletion-metadata.js';
import { closedEventsReady } from '../output-finalization/index.js';
import { StorageError } from '../protocol.js';
import { AttemptIntegrityError } from '../attempt-set-aside/index.js';
import type { SetAsideAttempt } from '../attempt-set-aside/index.js';
import { captureFacts, ownedAttempt } from './facts.js';
import { parent, summary, file, intentOwner } from './rows.js';
import { captureDeletionReply } from './replies.js';
import { releasedDeletionId } from '../output-copy-release/rows.js';
/** Read under the existing deletion transaction; no registration or caller proof. */
export function retirementRequest(
  db: SqlConnection,
  runs: { get(key: RunKey): Run },
  key: OutputDeletionKey,
): OutputRetirementRequest {
  const row = parent(db, key);
  requireCleanupControl(db, intentOwner(row));
  const progress = summary(db, key);
  if (progress.kind === 'unsent' || progress.stage !== 'files_absent') throw new StorageError('conflict');
  const facts = captureFacts(db, runs, {
    request: {
      scope: key.scope,
      runId: progress.runId,
      requestId: progress.requestId,
      expectedRunVersion: progress.runVersion,
    },
  });
  if (
    !facts.retirement ||
    facts.kind !== progress.kind ||
    facts.closureDigest !== row.closure_digest ||
    facts.run.activeAttemptId !== row.attempt_id ||
    facts.versions.length !== progress.fileCount
  )
    throw new AttemptIntegrityError(intentAttempt(row, key), 'deletion_mismatch');
  requireFileReceipts(db, key, progress.fileCount, row);
  const { binding, closure } = facts.retirement;
  const a = binding.key.attempt;
  if (!retainedEvents(db, a.attemptId, binding.key.runId, closure.finalAgentSeq))
    throw new AttemptIntegrityError(ownedAttempt(binding), 'event_history_mismatch');
  return captureOutputRetirementRequest({
    version: 1,
    purpose: 'performance',
    ...a,
    journalAuthority: binding.journalAuthority,
    runId: binding.key.runId,
    // Decision 057: a Run whose copy was released keeps the release ID, so the agent sees one request.
    deletionId: releasedDeletionId(db, a.attemptId) ?? progress.id,
    deletionVersion: progress.deletionVersion,
    closure,
  });
}
export function retainedEvents(db: SqlConnection, attemptId: string, runId: string, end: number): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM execution_records e JOIN event_cursors c ON c.attempt_id=e.attempt_id
  CROSS JOIN (SELECT ? AS final_agent_seq) h WHERE e.attempt_id=? AND e.run_id=? AND e.event_pending=0
  AND c.run_id=e.run_id AND c.organization_id=e.organization_id AND c.workspace_id=e.workspace_id
  AND c.intent_digest=e.intent_digest AND c.journal_authority=e.journal_authority AND c.generation=e.acknowledged_generation
  AND (SELECT count(*) FROM run_events WHERE attempt_id=e.attempt_id AND generation=1)=c.durable_through
  AND ${closedEventsReady('h.final_agent_seq')}`,
    )
    .get(end, attemptId, runId);
}
function requireFileReceipts(db: SqlConnection, key: OutputDeletionKey, count: number, row: Row): void {
  for (let ordinal = 0; ordinal < count; ordinal++) {
    const fileKey = { ...key, ordinal };
    const current = captureDeletionReply({ kind: 'getOutputDeletionFile', key: fileKey }, file(db, fileKey));
    if (!('phase' in current) || current.phase !== 'absent' || current.namespaceIdentity !== row.namespace_identity)
      throw new AttemptIntegrityError(intentAttempt(row, key), 'deletion_mismatch');
  }
}
type Row = Record<string, unknown>;
/** The deletion intent's attempt, named by its stored row under the deletion key. */
function intentAttempt(row: Row, key: OutputDeletionKey): SetAsideAttempt {
  if (typeof row.attempt_id !== 'string') throw new StorageError('unavailable');
  const { organizationId, workspaceId } = key.scope;
  return { attemptId: row.attempt_id, runId: key.runId, organizationId, workspaceId };
}
