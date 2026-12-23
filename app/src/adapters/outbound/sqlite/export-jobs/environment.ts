import type { Offer } from '@beetle/contracts';
import type { RunEnvironment, SuiteRevision } from '@beetle/contracts/api';
import type { CreateExportCommand } from '../../../../ports/exports.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import type { SqlConnection } from '../connection.js';
import { lower } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { refused, requireChoice, resolveRunEnvironment } from '../run-environment.js';
import { storedJson } from '../stored-values.js';

export interface ExportedConfiguration {
  /** The revision, with the configuration and manifest the script is built from. */
  readonly revision: SuiteRevision;
  readonly environment: RunEnvironment | null;
}
/** A run export of an environment's run repeats what that run executed, not what the environment says now. */
function ofRun(db: SqlConnection, revision: SuiteRevision, runId: string): ExportedConfiguration {
  const row = db
    .prepare(
      `SELECT a.offer_json,r.snapshot_json FROM runs r JOIN attempts a ON a.id=r.active_attempt_id
      WHERE r.id=? AND r.organization_id=? AND r.workspace_id=? AND r.revision_id=?`,
    )
    .get(lower(runId), revision.scope.organizationId, revision.scope.workspaceId, revision.id);
  requireRule(row !== undefined, 'not_found');
  if (typeof row.offer_json !== 'string' || typeof row.snapshot_json !== 'string')
    throw new StorageError('unavailable');
  const offer = storedJson(row.offer_json) as Offer;
  const { environment } = storedJson(row.snapshot_json) as { environment?: RunEnvironment };
  requireRule(environment !== undefined, 'conflict');
  return { revision: { ...revision, config: offer.config, inputManifest: offer.inputs }, environment };
}
export function exportedConfiguration(
  db: SqlConnection,
  revision: SuiteRevision,
  command: CreateExportCommand,
): ExportedConfiguration {
  if (command.runId !== undefined) return ofRun(db, revision, command.runId);
  const { environmentId, scope } = command.request;
  requireChoice(revision, environmentId);
  if (environmentId === undefined) return { revision, environment: null };
  const resolved = resolveRunEnvironment(db, scope, revision, environmentId);
  if (resolved.problems.length) throw refused(resolved.problems);
  return { revision: resolved.revision, environment: resolved.run };
}
