import type { SqlConnection, SqlInputValue } from '../connection.js';
import { boundedCopy, lower, scopeKey } from '../input-values.js';
import { requireFact } from '../retention-accounting/facts.js';
import type { prepareRetentionApply } from './facts.js';
type Prepared = ReturnType<typeof prepareRetentionApply>;

/** Bound parameters per statement: well under SQLite's 32766 and PostgreSQL's 65535. */
const BOUND_LIMIT = 8000;
/**
 * Multi-row INSERTs in the given order, chunked under the bound-parameter limit. Row triggers
 * still fire once per row, in order. Every row must be inserted.
 */
function insertRows(db: SqlConnection, head: string, row: string, values: readonly (readonly SqlInputValue[])[]) {
  const width = values[0]?.length ?? 1;
  const size = Math.max(1, Math.floor(BOUND_LIMIT / width));
  for (let start = 0; start < values.length; start += size) {
    const chunk = values.slice(start, start + size);
    const sql = `${head} VALUES ${chunk.map(() => row).join(',')}`;
    requireFact(Number(db.prepare(sql).run(...chunk.flat()).changes) === chunk.length);
  }
}
type Rows = readonly (readonly SqlInputValue[])[];
/** The exact parameter rows each write binds, so the pre-write checks see what SQL will. */
export const applyRows = {
  /** Every child's intent, in page order (the same row Begin inserts). */
  intents: (p: Prepared): Rows => p.children.map((child) => child.parameters),
  /** Every child's published-file rows, child by child in ordinal order. */
  files: (p: Prepared): Rows => p.files.map((file) => file.parameters),
  /** Every child's Begin receipt, exactly as writeMutationReceipt stores it. */
  receipts: (p: Prepared): Rows =>
    p.children.map((child) => [
      scopeKey(child.command.request.scope),
      lower(child.command.request.requestId),
      child.command.intentDigest,
      JSON.stringify(boundedCopy(child.summary, 4096)),
    ]),
  progress: (p: Prepared): Rows =>
    p.children.map((child, ordinal) => [
      p.snapshot.id,
      ordinal,
      child.original.runId,
      child.command.id,
      child.summary.requestId,
      child.progress,
    ]),
};
export function writeIntents(db: SqlConnection, rows: Rows): void {
  insertRows(
    db,
    `INSERT INTO output_deletion_intents(id,run_id,attempt_id,organization_id,workspace_id,request_id,run_version,
      deletion_version,version,kind,requested_at,closure_digest,retained_payload_bytes,metadata_bytes,file_count,pending_files)`,
    '(?,?,?,?,?,?,?,1,1,?,?,?,?,?,?,?)',
    rows,
  );
}
export function writeFiles(db: SqlConnection, rows: Rows): void {
  insertRows(
    db,
    'INSERT INTO output_deletion_files(deletion_id,attempt_id,ordinal,original_version,version,absent)',
    '(?,?,?,?,1,0)',
    rows,
  );
}
export function writeReceipts(db: SqlConnection, rows: Rows): void {
  insertRows(db, 'INSERT INTO receipts(scope_key,request_id,digest,result_json)', '(?,?,?,?)', rows);
}
export function writeProgress(db: SqlConnection, rows: Rows): void {
  insertRows(
    db,
    'INSERT INTO retention_progress(snapshot_id,ordinal,run_id,deletion_id,request_id,body_json)',
    '(?,?,?,?,?,?)',
    rows,
  );
}
