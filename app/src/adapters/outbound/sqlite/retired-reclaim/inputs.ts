import type { SqlConnection } from '../connection.js';
import { storedUuid } from '../stored-values.js';
import { StorageError } from '../protocol.js';
import { reclaimIdentity } from './candidates.js';
import type { ReclaimPosition } from './cursor.js';

/**
 * Inputs of one retired workspace that still hold bytes: published or failed, never yet asked
 * to delete. `inputs_recovery` (state, organisation, workspace, id) serves each state; the
 * workspace must be retired, so a cursor that claims a live workspace selects nothing.
 */
export const retiredInputsSql = `SELECT i.id FROM input_blobs i INDEXED BY inputs_recovery
 WHERE i.state=? AND i.organization_id=? AND i.workspace_id=? AND i.delete_request_id IS NULL
 AND EXISTS(SELECT 1 FROM workspaces w WHERE w.organization_id=i.organization_id AND w.id=i.workspace_id AND w.retired=1)
 LIMIT ?`;
const beginSql = `UPDATE input_blobs SET state='deleting',version=version+1,reason=NULL,delete_request_id=?
 WHERE organization_id=? AND workspace_id=? AND id=? AND state=? AND delete_request_id IS NULL`;

/**
 * Decision 056: begins the ordinary input deletion (`deleting`) for at most `limit` inputs of a
 * retired workspace, revision- and export-named ones included (migration 050). The request ID is
 * derived from the input, so a replayed turn finds nothing left to begin. Input maintenance then
 * removes the bytes and releases the charge exactly as for an explicit delete. Returns the count.
 */
export function reclaimRetiredInputs(db: SqlConnection, at: ReclaimPosition, limit: number): number {
  let begun = 0;
  for (const state of ['published', 'failed'] as const) {
    if (begun >= limit) break;
    const rows = db.prepare(retiredInputsSql).all(state, at.organizationId, at.workspaceId, limit - begun);
    for (const row of rows) {
      const id = storedUuid(row.id);
      const requestId = reclaimIdentity('input', `${at.organizationId}/${at.workspaceId}/${id}`);
      const changed = db.prepare(beginSql).run(requestId, at.organizationId, at.workspaceId, id, state).changes;
      if (changed !== 1) throw new StorageError('conflict');
      begun++;
    }
  }
  return begun;
}
