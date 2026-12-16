import type { SqlConnection } from '../connection.js';
import type { Run, WorkspaceScope } from '@beetle/contracts/api';
import type { RunKey } from '../../../../ports/runs.js';
import type { InitialReads } from '../output-deletion/index.js';
import { batchedFactRows } from '../output-deletion/fact-rows.js';
import { cachedRuns } from '../retention-selection/window-reads.js';
import { normalizedScope } from '../suites.js';
import { StorageError } from '../protocol.js';
import { lower, scopeKey } from '../input-values.js';

const marks = (count: number) => Array.from({ length: count }, () => '?').join(',');
function present(db: SqlConnection, sql: (marks: string) => string, keys: readonly string[], ...lead: string[]) {
  const rows = db.prepare(sql(marks(keys.length))).all(...lead, ...keys);
  return new Set(rows.map((row) => String(row.key)));
}
/** The reads of one page of candidates, made once for the whole page. */
export interface ApplyReads {
  readonly runs: { get(key: RunKey): Run };
  readonly initial: InitialReads;
  receiptExists(requestId: string): boolean;
}
/**
 * A retention page's per-candidate reads, set-based: four Run projection reads, the deletion
 * fact rows (fact-rows.ts) and one read each for intents, pins and receipts. A Run or request
 * outside the page is read directly. Every answer equals the one-candidate read.
 */
export function applyReads(
  db: SqlConnection,
  runs: { get(key: RunKey): Run },
  owner: WorkspaceScope,
  members: readonly { readonly id: string; readonly requestId: string }[],
): ApplyReads {
  const scope = normalizedScope(owner);
  const ids = members.map((member) => lower(member.id));
  const requests = members.map((member) => member.requestId);
  const cached = cachedRuns(db, runs, scope, ids);
  const known = new Set(ids);
  const intents = present(db, (m) => `SELECT run_id AS key FROM output_deletion_intents WHERE run_id IN (${m})`, ids);
  const pins = present(db, (m) => `SELECT run_id AS key FROM run_pins WHERE run_id IN (${m})`, ids);
  const key = scopeKey(owner);
  const receipts = present(
    db,
    (m) => `SELECT request_id AS key FROM receipts WHERE scope_key=? AND request_id IN (${m})`,
    requests,
    key,
  );
  const askedRequests = new Set(requests);
  const rows = batchedFactRows(
    db,
    cached.settled.map((run) => run.activeAttemptId),
  );
  return {
    runs: { get: cached.get },
    initial: {
      rows,
      hasIntent: (runId) =>
        known.has(runId)
          ? intents.has(runId)
          : !!db.prepare('SELECT id FROM output_deletion_intents WHERE run_id=?').get(runId),
      requireUnpinned: (runId) => {
        const id = runId.toLowerCase();
        const pinned = known.has(id)
          ? pins.has(id)
          : !!db.prepare('SELECT 1 FROM run_pins WHERE run_id=? LIMIT 1').get(id);
        if (pinned) throw new StorageError('run_pinned');
      },
    },
    receiptExists: (requestId) =>
      askedRequests.has(requestId)
        ? receipts.has(requestId)
        : !!db.prepare('SELECT 1 FROM receipts WHERE scope_key=? AND request_id=?').get(key, requestId),
  };
}
