import type { SqlConnection } from '../connection.js';
import { storedFlag, storedInteger, storedUuid } from '../stored-values.js';
import { sha256 } from '../input-values.js';
import type { ReclaimPosition } from './cursor.js';
/**
 * A Run is offered to Begin only when backend settlement can later purge it: terminal, exactly one
 * attempt and no export job bound to that attempt or its queue order. Retirement releases pins
 * (decision 056) and settlement purges notes (migration 047), so noted and formerly pinned Runs
 * are offered too; the pin probe stays as the guard migration 033 enforces. Indexed probes only.
 */
export const reclaimableSql = `r.state IN ('finished','cancelled','errored') AND r.outcome!='pending'
 AND NOT EXISTS(SELECT 1 FROM output_deletion_intents d WHERE d.run_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM run_pins p WHERE p.run_id=r.id)
 AND (SELECT count(*) FROM (SELECT 1 FROM attempts a WHERE a.run_id=r.id LIMIT 2))=1
 AND NOT EXISTS(SELECT 1 FROM export_jobs x WHERE x.attempt_id=r.active_attempt_id)
 AND NOT EXISTS(SELECT 1 FROM execution_orders o JOIN export_jobs x ON x.queue_order=o.queue_order
  WHERE o.attempt_id=r.active_attempt_id)`;
export interface ReclaimRow {
  readonly id: string;
  readonly version: number;
  readonly open: boolean;
}
export interface WorkspaceRow {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly retired: boolean;
}
export const nextWorkspaceSql = `SELECT organization_id,id,retired FROM workspaces INDEXED BY workspaces_page
 WHERE (organization_id,id)>(?,?) ORDER BY organization_id,id LIMIT 1`;
/**
 * Run headers are read only while their workspace is retired, so a forged or stale cursor
 * that claims to be inside a live workspace yields nothing rather than an intent.
 */
export const retiredRunsSql = `SELECT r.id,r.version,(${reclaimableSql}) open FROM runs r INDEXED BY runs_page
 WHERE r.organization_id=? AND r.workspace_id=? AND r.id>?
 AND EXISTS(SELECT 1 FROM workspaces w WHERE w.organization_id=r.organization_id AND w.id=r.workspace_id AND w.retired=1)
 ORDER BY r.id LIMIT ?`;
/** One indexed keyset step; live workspaces are read and skipped, never inspected further. */
export function nextWorkspace(db: SqlConnection, after: ReclaimPosition): WorkspaceRow | null {
  const row = db.prepare(nextWorkspaceSql).get(after.organizationId, after.workspaceId);
  if (!row) return null;
  return {
    organizationId: storedUuid(row.organization_id),
    workspaceId: storedUuid(row.id),
    retired: storedFlag(row.retired) === 1,
  };
}
/** At most `limit` Run headers of one retired workspace after the cursor Run. */
export function retiredRuns(db: SqlConnection, at: ReclaimPosition, limit: number): readonly ReclaimRow[] {
  const rows = db.prepare(retiredRunsSql).all(at.organizationId, at.workspaceId, at.runId, limit);
  return rows.map((row) => ({
    id: storedUuid(row.id),
    version: storedInteger(row.version, 1),
    open: storedFlag(row.open) === 1,
  }));
}
/** Deterministic per-Run identities: a lost reply replays the same Begin, and run_id stays unique. */
export function reclaimIdentity(kind: 'deletion' | 'request' | 'input', key: string): string {
  const hex = sha256(`beetle-lab.retired-reclaim.${kind}.v1\n${key}`);
  const variant = ((Number.parseInt(hex[16]!, 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
