/** Decision 099: who may download a heap snapshot follows the environment its run was in. */
import { RECORDINGS } from '@beetle/contracts/recordings';
import type { EnvironmentSettings } from '../../../../domain/environments/index.js';
import type { SnapshotSource } from '../../../../ports/run-artifacts.js';
import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';

/**
 * Admins only when the environment is so now, or was when the run was created: neither opening it later nor closing
 * it later gives the file to anyone but an Admin. Undefined for every other kind of file.
 */
export function snapshotSource(db: SqlConnection, runId: string, kind: string): SnapshotSource | undefined {
  if (kind !== RECORDINGS.heapSnapshot.kind) return undefined;
  const run = db.prepare('SELECT environment_id,environment_version FROM runs WHERE id=?').get(runId);
  if (!run) throw new StorageError('not_found');
  if (run.environment_id === null) return { adminsOnly: false, environment: null };
  const versions = db
    .prepare(
      `SELECT v.version,v.document_json FROM environments e
       JOIN environment_versions v ON v.environment_id=e.id AND v.version IN (e.version,?) WHERE e.id=?`,
    )
    .all(run.environment_version as number, run.environment_id as string)
    .map((row) => ({
      version: Number(row.version),
      settings: JSON.parse(row.document_json as string) as EnvironmentSettings,
    }));
  const then = versions.find(({ version }) => version === Number(run.environment_version));
  // An environment that cannot be read says nothing about who may have the file.
  if (!then) throw new StorageError('unavailable');
  return { adminsOnly: versions.some(({ settings }) => settings.adminsOnly), environment: then.settings.name };
}
