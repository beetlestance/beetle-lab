import { requireCleanupControl, type CleanupOriginal } from '../cleanup-control/index.js';
import type { SqlConnection, SqlOutputValue } from '../connection.js';
import type {
  OutputDeletionSummary,
  OutputDeletionFile,
  OutputDeletionKey,
  OutputDeletionFileKey,
} from '../../../../ports/output-deletion-metadata.js';
import { loadOutput } from '../output-custody/index.js';
import { StorageError } from '../protocol.js';
import { lower } from '../input-values.js';
import { binding } from './facts.js';
import { captureStoredSummary } from './replies.js';
import { storedFlag, storedInteger, storedUuid } from '../stored-values.js';
export type Row = Record<string, SqlOutputValue>;
export function parent(db: SqlConnection, key: OutputDeletionKey): Row {
  const row = db
    .prepare(`SELECT * FROM output_deletion_intents WHERE id=? AND run_id=? AND organization_id=? AND workspace_id=?`)
    .get(lower(key.id), lower(key.runId), lower(key.scope.organizationId), lower(key.scope.workspaceId));
  if (!row) throw new StorageError('not_found');
  return row;
}
export function summary(db: SqlConnection, key: OutputDeletionKey): OutputDeletionSummary {
  const row = parent(db, key);
  const counts = db
    .prepare(
      `SELECT count(*) files,coalesce(sum(preparation_identity IS NOT NULL),0) prepared,
    coalesce(sum(absent),0) absent FROM output_deletion_files WHERE deletion_id=?`,
    )
    .get(lower(key.id))!;
  if (counts.files !== row.file_count || counts.absent !== Number(row.file_count) - Number(row.pending_files))
    throw new StorageError('unavailable');
  return captureStoredSummary({
    id: row.id,
    scope: { kind: 'workspace', organizationId: row.organization_id, workspaceId: row.workspace_id },
    requestId: row.request_id,
    runId: row.run_id,
    runVersion: row.run_version,
    deletionVersion: 1,
    version: row.version,
    kind: row.kind,
    stage: row.pending_files === 0 ? 'files_absent' : 'pending',
    fileCount: row.file_count,
    preparedCount: counts.prepared,
    absentCount: counts.absent,
    retainedPayloadBytes: row.retained_payload_bytes,
    metadataBytes: row.metadata_bytes,
    requestedAt: row.requested_at,
  });
}
/** A scanned intent's key cells, checked before they select the intent again. */
export function intentKey(row: Row): OutputDeletionKey {
  return {
    id: storedUuid(row.id),
    runId: storedUuid(row.run_id),
    scope: {
      kind: 'workspace',
      organizationId: storedUuid(row.organization_id),
      workspaceId: storedUuid(row.workspace_id),
    },
  };
}
/** Intent identity cells checked before they select cleanup control or custody. */
export function intentOwner(row: Row): CleanupOriginal {
  return {
    runId: storedUuid(row.run_id),
    attemptId: storedUuid(row.attempt_id),
    organizationId: storedUuid(row.organization_id),
    workspaceId: storedUuid(row.workspace_id),
  };
}
export function file(db: SqlConnection, key: OutputDeletionFileKey): OutputDeletionFile {
  const intent = parent(db, key);
  const owner = intentOwner(intent);
  requireCleanupControl(db, owner);
  const row = db
    .prepare('SELECT * FROM output_deletion_files WHERE deletion_id=? AND ordinal=?')
    .get(lower(key.id), key.ordinal);
  if (!row) throw new StorageError('not_found');
  const owned = binding(db, owner.runId, owner.attemptId);
  const output = loadOutput(db, owned);
  if (output.kind !== 'adopted' || output.sourceDigest !== intent.closure_digest) throw new StorageError('unavailable');
  const artifact = output.artifacts[key.ordinal];
  if (!artifact || artifact.version !== row.original_version) throw new StorageError('unavailable');
  return {
    deletionId: storedUuid(intent.id),
    deletionVersion: 1,
    record: { binding: owned, artifact },
    ...fileState(row),
  };
}
const storedHash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
/** The file row's own progress cells, as the table CHECK admits them; anything else is unavailable. */
function fileState(
  row: Row,
): Pick<OutputDeletionFile, 'version' | 'phase' | 'namespaceIdentity' | 'preparationIdentity'> {
  const version = storedInteger(row.version, 1, 3);
  const absent = storedFlag(row.absent);
  const { namespace_identity: namespace, preparation_identity: preparation } = row;
  const consistent =
    version === 1
      ? namespace === null && preparation === null && absent === 0
      : storedHash(namespace) && storedHash(preparation) && absent === version - 2;
  if (!consistent) throw new StorageError('unavailable');
  return {
    version,
    phase: absent === 1 ? 'absent' : version === 1 ? 'pending_preparation' : 'prepared',
    namespaceIdentity: namespace as string | null,
    preparationIdentity: preparation as string | null,
  };
}
