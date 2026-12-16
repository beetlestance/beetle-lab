import type { SqlConnection } from '../connection.js';
import type { WorkspaceScope } from '@beetle/contracts/api';
import { captureRetentionSnapshot, RETENTION_SNAPSHOT_BODY_BYTES } from '../../../../domain/retention/index.js';
import type { RetentionSnapshot } from '../../../../domain/retention/index.js';
import { encodeCanonicalJson } from '@beetle/contracts';
import { requireFact } from '../retention-accounting/facts.js';
import { StorageError } from '../protocol.js';
import { storedInteger, storedRecord, storedTimestamp, storedUuid } from '../stored-values.js';
import type { Header } from './facts.js';
export function snapshotById(db: SqlConnection, scope: WorkspaceScope, id: string) {
  const row = db
    .prepare(
      `SELECT id,state,completed_at,CASE WHEN length(CAST(apply_json AS BLOB))<=2048 THEN apply_json END applied,CASE WHEN length(CAST(body_json AS BLOB))<=32768 THEN body_json END body
  FROM retention_snapshots WHERE id=? AND organization_id=? AND workspace_id=?`,
    )
    .get(id, scope.organizationId, scope.workspaceId);
  if (!row) throw new StorageError('not_found');
  requireFact(typeof row.body === 'string', 'unavailable');
  let snapshot: RetentionSnapshot;
  try {
    snapshot = captureRetentionSnapshot(JSON.parse(row.body as string));
  } catch {
    throw new StorageError('unavailable');
  }
  requireFact(
    snapshot.id === row.id && encodeCanonicalJson(snapshot, RETENTION_SNAPSHOT_BODY_BYTES) === row.body,
    'unavailable',
  );
  // The body's scope decides where Apply begins deletions; it must be the row's own scope.
  requireFact(
    snapshot.scope.kind === 'workspace' &&
      snapshot.scope.organizationId.toLowerCase() === scope.organizationId.toLowerCase() &&
      snapshot.scope.workspaceId.toLowerCase() === scope.workspaceId.toLowerCase(),
    'unavailable',
  );
  return { snapshot, state: row.state, completedAt: row.completed_at, applyBody: row.applied, body: row.body };
}
export function previewHeaders(
  db: SqlConnection,
  scope: WorkspaceScope,
  limit: number,
  cursor: RetentionSnapshot['cursor'],
) {
  const after = cursor ? ' AND (requested_at,id)<(?,?)' : '';
  const args = cursor ? [cursor.requestedAt, cursor.id] : [];
  // One extra header is a bounded existence probe, never a fact/candidate evaluation.
  return db
    .prepare(
      `SELECT id,version,state,outcome,requested_at FROM runs INDEXED BY runs_overview_recent
  WHERE organization_id=? AND workspace_id=?${after} ORDER BY requested_at DESC,id DESC LIMIT ?`,
    )
    .all(scope.organizationId, scope.workspaceId, ...args, limit + 1)
    .map(captureHeader);
}
const states = new Set(['queued', 'dispatching', 'active', 'finalizing', 'finished', 'cancelled', 'errored']);
const outcomes = new Set(['pending', 'passed', 'failed', 'inconclusive']);
/** Run header cells that retention compares and orders by; checked before any decision. */
export function captureHeader(input: unknown): Header {
  const row = storedRecord(input);
  storedUuid(row.id);
  storedInteger(row.version, 1);
  storedTimestamp(row.requested_at);
  if (!states.has(row.state as string) || !outcomes.has(row.outcome as string)) throw new StorageError('unavailable');
  return row as unknown as Header;
}
