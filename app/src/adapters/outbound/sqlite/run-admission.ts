import type { Offer } from '@beetle/contracts';
import type { CreateRunRequest, Environment, Run, SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import { isProtected, problem } from '../../../domain/environments/index.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import type { EnvironmentDemand } from './agents/demand.js';
import type { SqlConnection } from './connection.js';
import { readEnvironment } from './environments/records.js';
import { StorageError } from './protocol.js';
import {
  protectionRefusal,
  refused,
  requireChoice,
  requireExpected,
  resolvedDigest,
  resolveRunEnvironment,
} from './run-environment.js';
import type { ResolvedEnvironment } from './run-environment.js';
import { storedJson } from './stored-values.js';

export const environmentDemand = (environment: Environment): EnvironmentDemand => ({
  label: environment.agentLabel,
  protected: isProtected(environment),
});

function requireAllowed(db: SqlConnection, environment: Environment): void {
  const refusal = protectionRefusal(db, environment);
  if (refusal) throw new StorageError(refusal);
}
/** The environment a new run is made for, or nothing for a suite without environments. */
export function admitEnvironment(
  db: SqlConnection,
  scope: WorkspaceScope,
  revision: SuiteRevision,
  request: CreateRunRequest,
): ResolvedEnvironment | undefined {
  requireChoice(revision, request.environmentId);
  if (request.environmentId === undefined) {
    requireRule(request.expectedDigest === undefined);
    return undefined;
  }
  const resolved = resolveRunEnvironment(db, scope, revision, request.environmentId);
  requireAllowed(db, resolved.environment);
  if (resolved.problems.length) throw refused(resolved.problems);
  requireExpected(resolved.environment, resolved.digest, request.expectedDigest);
  return resolved;
}
/**
 * A retry copies the source run's resolved configuration and environment version. Who may do it, and whether the
 * environment still takes runs, is judged by the environment as it is now.
 */
export function retryEnvironment(db: SqlConnection, source: Run, expected: string | undefined) {
  const made = source.environment!;
  const current = readEnvironment(db, source.scope, made.id);
  if (current.archived) throw refused([problem('archived', '/environmentId', `${current.name} is archived`)]);
  requireAllowed(db, current);
  const row = db
    .prepare('SELECT offer_json FROM attempts WHERE id=? AND run_id=?')
    .get(source.activeAttemptId, source.id);
  if (typeof row?.offer_json !== 'string') throw new StorageError('unavailable');
  const offer = storedJson(row.offer_json) as Offer;
  requireExpected(current, resolvedDigest(source.revisionDigest, made, offer.config, offer.inputs), expected);
  const then = readEnvironment(db, source.scope, made.id, made.version);
  return {
    config: offer.config,
    inputManifest: offer.inputs,
    demand: { label: then.agentLabel, protected: isProtected(current) || isProtected(then) },
  };
}
