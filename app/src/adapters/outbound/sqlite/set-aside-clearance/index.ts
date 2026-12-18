import type { Run, RunSetAsideClearance } from '@beetle/contracts/api';
import type { SqlConnection } from '../connection.js';
import type { ClearRunSetAsideCommand, RunKey, RunSetAsideClearanceOutcome } from '../../../../ports/runs.js';
import { AttemptIntegrityError } from '../attempt-set-aside/index.js';
import type { SetAsideReason } from '../attempt-set-aside/index.js';
import { lower } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { storedTimestamp } from '../stored-values.js';
import { transaction } from '../transaction.js';
import { requireVisibleOrganization, requireVisibleWorkspace } from '../workspace-retirement/visibility.js';
import { recheckSetAside } from './checks.js';
export { setAsideRefusals } from '../attempt-set-aside/index.js';

type Runs = { get(key: RunKey): Run };
type Row = Record<string, unknown>;
type LogWrite = (line: string) => void;
const MARKER_COLUMNS = ['attempt_id', 'run_id', 'organization_id', 'workspace_id', 'reason', 'lane', 'set_aside_at'];
/** Thrown inside the transaction so it rolls back; the marker and every row stay as they were. */
class StillInconsistent extends Error {
  constructor(readonly reason: SetAsideReason) {
    super('Set-aside attempt still inconsistent');
  }
}

/**
 * Decision 064: one metadata transaction clears the marker of the Run's active attempt. It writes
 * the permanent clearance row (the repair frame the marker's delete trigger requires), deletes the
 * marker, then re-runs the checks; if any still fails, the whole transaction rolls back and the
 * refusal names the current reason. A replay of the same request returns the recorded clearance.
 */
export function clearSetAside(
  db: SqlConnection,
  runs: Runs,
  command: ClearRunSetAsideCommand,
  log: LogWrite = (line) => process.stderr.write(line),
): RunSetAsideClearanceOutcome {
  try {
    const result: Cleared | Refused = transaction(db, () => clear(db, runs, command));
    if (result.kind === 'cleared' && result.fresh) {
      const { attemptId, id: runId, reason, lane } = result.clearance;
      const line = { component: 'metadata', event: 'attempt_set_aside_cleared', attemptId, runId, reason, lane };
      log(`${JSON.stringify(line)}\n`);
    }
    return result.kind === 'cleared' ? { kind: 'cleared', clearance: result.clearance } : result;
  } catch (error) {
    if (error instanceof StillInconsistent) return { kind: 'refused', reason: error.reason };
    throw error;
  }
}

type Cleared = { kind: 'cleared'; clearance: RunSetAsideClearance; fresh: boolean };
type Refused = Extract<RunSetAsideClearanceOutcome, { kind: 'refused' }>;
function clear(db: SqlConnection, runs: Runs, command: ClearRunSetAsideCommand): Cleared | Refused {
  const scope = command.request.scope;
  requireVisibleOrganization(db, scope.organizationId);
  requireVisibleWorkspace(db, scope);
  const replay = db
    .prepare('SELECT * FROM attempt_set_aside_clearances WHERE request_id=?')
    .get(lower(command.request.requestId));
  if (replay) return { kind: 'cleared', clearance: replayed(replay, command), fresh: false };
  const run = runs.get({ scope, id: command.id });
  const attemptId = lower(run.activeAttemptId);
  if (attemptId !== lower(command.request.attemptId)) throw new StorageError('not_found');
  if (!['finished', 'cancelled', 'errored'].includes(run.state) || run.outcome === 'pending')
    throw new StorageError('run_active');
  const marker = db
    .prepare(
      'SELECT * FROM attempt_set_asides WHERE attempt_id=? AND run_id=? AND organization_id=? AND workspace_id=?',
    )
    .get(attemptId, lower(run.id), lower(scope.organizationId), lower(scope.workspaceId));
  if (!marker) return { kind: 'refused', reason: 'not_set_aside' };
  db.prepare(
    `INSERT INTO attempt_set_aside_clearances(request_id,attempt_id,run_id,organization_id,workspace_id,reason,lane,
  set_aside_at,cleared_at,actor) VALUES(?,?,?,?,?,?,?,?,?,'owner_session')`,
  ).run(lower(command.request.requestId), ...MARKER_COLUMNS.map((column) => marker[column] ?? null), command.clearedAt);
  db.prepare('DELETE FROM attempt_set_asides WHERE attempt_id=?').run(attemptId);
  try {
    recheckSetAside(db, runs, run);
  } catch (error) {
    if (error instanceof AttemptIntegrityError) throw new StillInconsistent(error.reason);
    throw error;
  }
  return { kind: 'cleared', clearance: clearance(marker, command.clearedAt, command), fresh: true };
}

/** The stored clearance must name this request's Run, scope and attempt; anything else is a conflict. */
function replayed(row: Row, command: ClearRunSetAsideCommand): RunSetAsideClearance {
  const scope = command.request.scope;
  if (
    row.run_id !== lower(command.id) ||
    row.attempt_id !== lower(command.request.attemptId) ||
    row.organization_id !== lower(scope.organizationId) ||
    row.workspace_id !== lower(scope.workspaceId)
  )
    throw new StorageError('conflict');
  return clearance(row, storedTimestamp(row.cleared_at), command);
}
function clearance(row: Row, clearedAt: string, command: ClearRunSetAsideCommand): RunSetAsideClearance {
  return {
    id: String(row.run_id),
    scope: { kind: 'workspace', organizationId: String(row.organization_id), workspaceId: String(row.workspace_id) },
    requestId: lower(command.request.requestId),
    attemptId: String(row.attempt_id),
    reason: row.reason as RunSetAsideClearance['reason'],
    lane: row.lane as RunSetAsideClearance['lane'],
    setAsideAt: storedTimestamp(row.set_aside_at),
    clearedAt,
  };
}
