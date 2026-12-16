import type { SqlConnection } from '../connection.js';
import { copyReleaseId } from '../../../../domain/copy-release/index.js';
import { sha256 } from '../input-values.js';
import { StorageError } from '../protocol.js';

/** The release ID an attempt's retirement requests carry once a release was recorded, else null. */
export function releasedDeletionId(db: SqlConnection, attemptId: string): string | null {
  const row = db.prepare('SELECT release_id FROM output_copy_releases WHERE attempt_id=?').get(attemptId);
  if (!row) return null;
  if (row.release_id !== copyReleaseId(attemptId, sha256)) throw new StorageError('unavailable');
  return row.release_id;
}

/** An agent-facing retirement deletion ID is the deletion's own ID or the attempt's release ID. */
export function agentDeletionId(deletionId: string, key: { id: string; attemptId: string }): boolean {
  return deletionId === key.id || deletionId === copyReleaseId(key.attemptId, sha256);
}
