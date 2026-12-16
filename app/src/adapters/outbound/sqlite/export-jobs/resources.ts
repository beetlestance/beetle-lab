import type { SqlConnection } from '../connection.js';
import type { ExecutionResourceFact } from '../../../../ports/execution-resources.js';
import { StorageError } from '../protocol.js';
import { storedInteger, storedRecord } from '../stored-values.js';
const columns =
  "'standalone_export' AS purpose,queue_order,source_profile AS profile_alias,registry_digest,cpu_millis,memory_bytes,pids,timeout_ms,output_bytes,staging_bytes,maximum_build_bytes AS storage_bytes,mode";
function read(db: SqlConnection, predicate: string, limit: number): ExecutionResourceFact[] {
  const rows = db
    .prepare(`SELECT ${columns} FROM export_jobs WHERE ${predicate} ORDER BY queue_order LIMIT ?`)
    .all(limit + 1);
  if (rows.length > limit) throw new StorageError('unavailable');
  return rows.map(captureExportResource);
}
export function chargedExportResources(db: SqlConnection): ExecutionResourceFact[] {
  return read(db, 'execution_charged=1', 64);
}
export function pendingExportResources(db: SqlConnection): ExecutionResourceFact[] {
  return read(db, "state='queued' AND cancellation_requested=0 AND possible_delivery=0", 4096);
}
/** Export jobs feed the same admission policy as runs; their stored resource cells are checked first. */
export function captureExportResource(input: unknown): ExecutionResourceFact {
  const row = storedRecord(input);
  if (row.purpose !== 'standalone_export') throw new StorageError('unavailable');
  if (row.queue_order !== null) storedInteger(row.queue_order, 1);
  profile(row.profile_alias, row.registry_digest);
  for (const key of [
    'cpu_millis',
    'memory_bytes',
    'pids',
    'timeout_ms',
    'output_bytes',
    'staging_bytes',
    'storage_bytes',
  ])
    storedInteger(row[key]);
  if (row.mode !== 'parallel' && row.mode !== 'isolated') throw new StorageError('unavailable');
  return row as unknown as ExecutionResourceFact;
}
function profile(alias: unknown, digest: unknown): void {
  const aliasValid = typeof alias === 'string' && alias.length >= 1 && alias.length <= 128;
  if (!aliasValid || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))
    throw new StorageError('unavailable');
}
