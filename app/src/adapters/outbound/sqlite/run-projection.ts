import type { SqlConnection, SqlOutputValue } from './connection.js';
import type { Run, WorkspaceScope } from '@beetle/contracts/api';
import { requireRule } from '../../../domain/namespaces/index.js';
import { creatorNames } from './access/attribution.js';
import { captureRunRow, runColumns } from './run-row.js';
import {
  captureRunNote,
  captureRunTimes,
  runNoteColumns,
  runTimeColumns,
  runTimeFilter,
  runTimeSource,
} from './run-annotations.js';
import { capturePinnedAt } from './run-pins/state.js';
import { captureSetAside, setAsideRows } from './attempt-set-aside/index.js';
import { sqlTextColumn } from './sql-columns.js';
import { StorageError } from './protocol.js';

type Row = Record<string, SqlOutputValue>;
/** A deferred projection: returns the Run, or throws that id's own failure. */
export type RunProjection = () => Run;
/** One batch never exceeds a history page or a retention window. */
export const RUN_PROJECTION_LIMIT = 256;
const marks = (count: number) => Array.from({ length: count }, () => '?').join(',');

function keyed(rows: readonly Row[], column: string): Map<string, Row[]> {
  const result = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row[column];
    if (typeof key !== 'string') continue;
    result.set(key, [...(result.get(key) ?? []), row]);
  }
  return result;
}
function runRows(db: SqlConnection, scope: WorkspaceScope, ids: readonly string[]): Map<string, Row[]> {
  const rows = db
    .prepare(
      `SELECT ${sqlTextColumn('id', 45, false, '', 'projected_id')},${runColumns} FROM runs
      WHERE organization_id=? AND workspace_id=? AND id IN (${marks(ids.length)})`,
    )
    .all(scope.organizationId, scope.workspaceId, ...ids);
  return keyed(rows, 'projected_id');
}
function noteRows(db: SqlConnection, scope: WorkspaceScope, ids: readonly string[]): Map<string, Row[]> {
  const rows = db
    .prepare(
      `SELECT ${sqlTextColumn('run_id', 45)},${runNoteColumns} FROM run_notes
      WHERE organization_id=? AND workspace_id=? AND run_id IN (${marks(ids.length)})`,
    )
    .all(scope.organizationId, scope.workspaceId, ...ids);
  return keyed(rows, 'run_id');
}
/** The first four runtime rows of each attempt, as readRunTimes reads them one attempt at a time. */
export function runTimeRows(db: SqlConnection, scope: WorkspaceScope, attempts: readonly string[]): Map<string, Row[]> {
  if (attempts.length === 0) return new Map();
  const rows = db
    .prepare(
      `SELECT attempt_id,run_id,seq,kind,observed_at FROM (SELECT e.attempt_id AS attempt_id,c.run_id AS run_id,
      ${runTimeColumns},ROW_NUMBER() OVER (PARTITION BY e.attempt_id ORDER BY e.seq) AS position
      FROM ${runTimeSource} WHERE e.attempt_id IN (${marks(attempts.length)}) AND ${runTimeFilter}
      AND c.organization_id=? AND c.workspace_id=?) AS runtime WHERE position<=4`,
    )
    .all(...attempts, scope.organizationId, scope.workspaceId);
  const result = keyed(rows, 'attempt_id');
  for (const group of result.values()) group.sort((a, b) => Number(a.seq) - Number(b.seq));
  return result;
}
/** Rows of one attempt that belong to the named run; the cursor is shared by all of them. */
export function attemptTimes(rows: Map<string, Row[]>, attemptId: string, runId: string) {
  return captureRunTimes((rows.get(attemptId) ?? []).filter((row) => row.run_id === runId));
}
function pinRows(db: SqlConnection, scope: WorkspaceScope, ids: readonly string[]): Map<string, Row[]> {
  const rows = db
    .prepare(
      `SELECT run_id,pinned_at FROM run_pins WHERE organization_id=? AND workspace_id=? AND run_id IN (${marks(ids.length)})`,
    )
    .all(scope.organizationId, scope.workspaceId, ...ids);
  return keyed(rows, 'run_id');
}
function only(rows: Map<string, Row[]>, id: string): Row | undefined {
  const found = rows.get(id);
  if (found !== undefined && found.length !== 1) throw new StorageError('unavailable');
  return found?.[0];
}

/**
 * Run projection for <=256 ids in five statements: runs, notes, runtime events, pins and set-aside
 * attempts (decision 064). Scope must already be lowercase (normalizedScope). Each projection
 * checks in a fixed order (not_found, note, times, row, pin, set-aside), so a damaged row fails only
 * its own id. RunReads.get is this with one id.
 */
export function projectRuns(db: SqlConnection, scope: WorkspaceScope, ids: readonly string[]): RunProjection[] {
  if (ids.length === 0) return [];
  if (ids.length > RUN_PROJECTION_LIMIT) throw new StorageError('invalid_input');
  ids = ids.map((id) => id.toLowerCase());
  const runs = runRows(db, scope, ids);
  const notes = noteRows(db, scope, ids);
  const attempts = [...new Set([...runs.values()].flat().map((row) => String(row.active_attempt_id)))];
  const times = runTimeRows(db, scope, attempts);
  const pins = pinRows(db, scope, ids);
  const setAsides = setAsideRows(db, scope, ids);
  const requesters = creatorNames(db, 'run', ids);
  return ids.map((id) => () => {
    const row = only(runs, id);
    requireRule(row !== undefined, 'not_found');
    const attemptId = String(row.active_attempt_id);
    const annotations = { ...captureRunNote(only(notes, id)), ...attemptTimes(times, attemptId, id) };
    const captured = captureRunRow(row, { scope, id }, annotations);
    const requester = requesters.get(captured.id);
    const run = requester === undefined ? captured : { ...captured, requestedBy: requester };
    const pinnedAt = capturePinnedAt(only(pins, run.id));
    const pinned = pinnedAt === null ? { ...run, pinned: false } : { ...run, pinned: true, pinnedAt };
    const setAside = captureSetAside(setAsides.get(id), attemptId);
    return setAside === null ? pinned : { ...pinned, setAside };
  });
}
