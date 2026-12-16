import type { SqlConnection, SqlOutputValue } from '../connection.js';
import { encodeCanonicalJson } from '@beetle/contracts';
import { BACKEND_CLEANUP_CONTROL_BYTES } from '../../../../ports/cleanup-control.js';
import { captureDeletionReply } from '../output-deletion/index.js';
import { accounting, requireFact } from '../retention-accounting/facts.js';
import { StorageError } from '../protocol.js';
import { storedJson } from '../stored-values.js';
import { scopeKey } from '../input-values.js';
import { verifySequences } from './sequences.js';
import type { prepareRetentionApply } from './facts.js';
type Prepared = ReturnType<typeof prepareRetentionApply>;
type Child = Prepared['children'][number];
type Row = Record<string, SqlOutputValue>;

const marks = (count: number) => Array.from({ length: count }, () => '?').join(',');
function byKey(rows: readonly Row[], key: string): Map<string, Row[]> {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) grouped.set(String(row[key]), [...(grouped.get(String(row[key])) ?? []), row]);
  return grouped;
}
/**
 * Begin's own checks, repeated for the whole page after every write: each Run still has the
 * captured version and terminal state, exactly one intent, no pin and its cleanup control.
 * Codes and per-child order are Begin's: conflict, conflict, run_pinned, capacity_unavailable.
 */
export function recheckApplyChildren(db: SqlConnection, p: Prepared): void {
  const ids = p.children.map((child) => child.original.runId);
  const list = marks(ids.length);
  const runs = byKey(db.prepare(`SELECT id,version,state,outcome FROM runs WHERE id IN (${list})`).all(...ids), 'id');
  const intents = byKey(
    db
      .prepare(`SELECT run_id,count(*) n FROM output_deletion_intents WHERE run_id IN (${list}) GROUP BY run_id`)
      .all(...ids),
    'run_id',
  );
  const pins = byKey(db.prepare(`SELECT run_id FROM run_pins WHERE run_id IN (${list})`).all(...ids), 'run_id');
  const controls = byKey(
    db
      .prepare(
        `SELECT attempt_id,run_id,organization_id,workspace_id FROM backend_cleanup_controls
      WHERE run_id IN (${list}) AND policy_version=1 AND reserved_bytes=?`,
      )
      .all(...ids, BACKEND_CLEANUP_CONTROL_BYTES),
    'run_id',
  );
  for (const child of p.children) recheckChild(child, { runs, intents, pins, controls });
}
function recheckChild(
  child: Child,
  rows: Readonly<Record<'runs' | 'intents' | 'pins' | 'controls', Map<string, Row[]>>>,
) {
  const key = child.original;
  const run = rows.runs.get(key.runId)?.[0];
  requireFact(
    run?.version === child.command.request.expectedRunVersion &&
      ['finished', 'cancelled', 'errored'].includes(String(run.state)) &&
      run.outcome !== 'pending',
  );
  requireFact(rows.intents.get(key.runId)?.[0]?.n === 1);
  if (rows.pins.has(key.runId)) throw new StorageError('run_pinned');
  const control = (rows.controls.get(key.runId) ?? []).some(
    (row) =>
      row.attempt_id === key.attemptId &&
      row.organization_id === key.organizationId &&
      row.workspace_id === key.workspaceId,
  );
  if (!control) throw new StorageError('capacity_unavailable');
}
/** As readMutationReceipt then the stored-reply comparison, for one child's batched row. */
function requireReceipt(child: Child, row: Row | undefined): void {
  requireFact(row !== undefined);
  if (row.digest !== child.command.intentDigest) throw new StorageError('conflict');
  if (typeof row.result_json !== 'string') throw new StorageError('unavailable');
  const value = storedJson(row.result_json);
  const summary = captureDeletionReply({ kind: 'beginOutputDeletion', command: child.command }, value);
  requireFact(encodeCanonicalJson(summary, 4096) === child.receiptCanonical);
}
/** Every child's exact intent, file rows and receipt, read set-based in three statements. */
export function verifyAppliedChildren(db: SqlConnection, p: Prepared): void {
  requireFact(db.isTransaction);
  const ids = p.children.map((child) => child.command.id);
  const list = marks(ids.length);
  const intents = byKey(
    db
      .prepare(
        `SELECT id,sequence,json_array(id,run_id,attempt_id,organization_id,workspace_id,request_id,run_version,deletion_version,version,kind,
  requested_at,closure_digest,retained_payload_bytes,metadata_bytes,file_count,pending_files,namespace_identity) binding
  FROM output_deletion_intents WHERE id IN (${list})`,
      )
      .all(...ids),
    'id',
  );
  const files = byKey(
    db
      .prepare(
        `SELECT deletion_id,ordinal,json_array(deletion_id,attempt_id,ordinal,original_version,version,namespace_identity,preparation_identity,absent) binding
  FROM output_deletion_files WHERE deletion_id IN (${list}) LIMIT ?`,
      )
      .all(...ids, p.files.length + 1),
    'deletion_id',
  );
  const requests = p.children.map((child) => child.summary.requestId);
  const receipts = byKey(
    db
      .prepare(
        `SELECT request_id,digest,CASE WHEN length(CAST(result_json AS BLOB))<=4096 THEN result_json ELSE NULL END result_json
  FROM receipts WHERE scope_key=? AND request_id IN (${marks(requests.length)})`,
      )
      .all(scopeKey(p.snapshot.scope), ...requests),
    'request_id',
  );
  p.children.forEach((child, index) => {
    const row = intents.get(child.command.id)?.[0];
    requireFact(row?.sequence === p.firstSequence + index && row.binding === child.intentBinding);
    const stored = [...(files.get(child.command.id) ?? [])].sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
    requireFact(stored.length === child.files.length);
    stored.forEach((file, ordinal) => requireFact(file.binding === child.files[ordinal]?.binding));
    requireReceipt(child, receipts.get(child.summary.requestId)?.[0]);
  });
}
export function verifyApplyTotals(db: SqlConnection, p: Prepared): void {
  requireFact(
    db
      .prepare('SELECT epoch FROM retention_workspace_epochs WHERE organization_id=? AND workspace_id=?')
      .get(p.snapshot.scope.organizationId, p.snapshot.scope.workspaceId)?.epoch === p.expectedEpoch,
  );
  requireFact(
    db.prepare('SELECT charged_bytes FROM installation_storage_usage WHERE id=1').get()?.charged_bytes === p.usage,
  );
  requireFact(encodeCanonicalJson(accounting(db), 1024) === encodeCanonicalJson(p.stats, 1024));
  verifySequences(db, p.sequences);
}
