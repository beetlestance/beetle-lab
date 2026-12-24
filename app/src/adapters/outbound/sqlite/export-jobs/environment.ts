import type { Offer } from '@beetle/contracts';
import type { ExportJob, RunEnvironment, SuiteRevision } from '@beetle/contracts/api';
import type { CreateExportCommand, ExportKey } from '../../../../ports/exports.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import type { SqlConnection } from '../connection.js';
import { lower } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { configDigest, refused, requireChoice, resolveRunEnvironment } from '../run-environment.js';
import { storedJson } from '../stored-values.js';
import { normalizedScope } from '../suites.js';
import type { Suites } from '../suites.js';

export interface ExportedConfiguration {
  /** The revision, with the configuration and manifest the script is built from. */
  readonly revision: SuiteRevision;
  readonly environment: NonNullable<ExportJob['environment']> | null;
}
function exported(revision: SuiteRevision, environment: RunEnvironment): ExportedConfiguration {
  const digest = configDigest(revision.digest, environment, revision.config, revision.inputManifest);
  return { revision, environment: { ...environment, digest } };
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
  return exported({ ...revision, config: offer.config, inputManifest: offer.inputs }, environment);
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
  return exported(resolved.revision, resolved.run);
}
/**
 * What an environment's script would be built from today, so that a script made before a value changed is not offered
 * as the current one. Empty for a suite read without an environment, and for one that cannot be resolved.
 */
export function currentExportDigest(db: SqlConnection, suites: Suites, key: ExportKey): string {
  if (key.environmentId === undefined) return '';
  const scope = normalizedScope(key.scope);
  const revision = suites.getRevision({ scope, id: key.id }, 'omit');
  if (!revision.environments) return 'none';
  const resolved = resolveRunEnvironment(db, scope, revision, key.environmentId);
  return resolved.problems.length ? 'none' : exported(resolved.revision, resolved.run).environment!.digest;
}
