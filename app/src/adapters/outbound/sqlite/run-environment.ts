import type { Environment, RunEnvironment, SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import { K6_INPUT_TOTAL_BYTES, k6InputBytes } from '@beetle/contracts/engine-config/k6';
import { digestMutationIntent } from '../../../application/namespaces/index.js';
import { isProtected, problem, resolveEnvironment } from '../../../domain/environments/index.js';
import type { Resolution, RunProblem } from '../../../domain/environments/index.js';
import { k6ConfigSchema } from '../execution-profiles/index.js';
import { isAdmin } from '../../../domain/access/index.js';
import { actingCaller, actingPerson } from './access/attribution.js';
import { loadPrincipal } from './access/common.js';
import type { SqlConnection } from './connection.js';
import { readEnvironment, settingsOf } from './environments/records.js';
import { sha256 } from './input-values.js';
import { RunRefused, StorageError } from './protocol.js';

/** Of exactly the configuration that runs and the environment version it came from. */
export function resolvedDigest(
  revisionDigest: string,
  environment: { id: string; version: number } | null,
  config: SuiteRevision['config'],
  inputManifest: SuiteRevision['inputManifest'],
): string {
  return digestMutationIntent(
    {
      kind: 'resolvedRun',
      revisionDigest,
      environment: environment ? { id: environment.id, version: environment.version } : null,
      config,
      inputManifest,
    },
    sha256,
  );
}
export interface ResolvedEnvironment {
  readonly environment: Environment;
  readonly run: RunEnvironment;
  readonly resolution: Resolution;
  readonly problems: RunProblem[];
  /** The revision with its configuration and manifest replaced by the resolved ones: what a run is made from. */
  readonly revision: SuiteRevision;
  readonly digest: string;
}
export const refused = (problems: readonly RunProblem[]) => new RunRefused(problems);

/** A suite with environments needs one named, and one without refuses one. */
export function requireChoice(revision: SuiteRevision, environmentId: string | undefined): void {
  if (revision.environments && environmentId === undefined)
    throw refused([problem('not_listed', '/environmentId', 'Choose an environment; this suite has environments')]);
  if (!revision.environments && environmentId !== undefined)
    throw refused([problem('not_listed', '/environmentId', 'This suite has no environments')]);
}
function engineProblems(resolution: Resolution): RunProblem[] {
  if (resolution.problems.length) return resolution.problems;
  if (!k6ConfigSchema.validate(resolution.config))
    return [problem('config_invalid', '/config', 'The configuration is not valid once this environment is filled in')];
  if (k6InputBytes(resolution.config) <= K6_INPUT_TOTAL_BYTES) return [];
  return [problem('config_invalid', '/datasets', 'Input files of one run may add up to 32 MiB at most')];
}
/** The one environment resolution behind run creation, preview and export. */
export function resolveRunEnvironment(
  db: SqlConnection,
  scope: WorkspaceScope,
  revision: SuiteRevision,
  environmentId: string,
): ResolvedEnvironment {
  const environment = readEnvironment(db, scope, environmentId);
  const resolution = resolveEnvironment({
    config: revision.config,
    part: revision.environments!,
    environmentId: environment.id,
    settings: settingsOf(environment),
  });
  const archived = environment.archived
    ? [problem('archived', '/environmentId', `${environment.name} is archived`)]
    : [];
  const problems = [...archived, ...engineProblems(resolution)];
  const resolved = { ...revision, config: resolution.config, inputManifest: resolution.inputManifest };
  const { id, version, name } = environment;
  return {
    environment,
    run: { id, version, name, service: resolution.service },
    resolution,
    problems,
    revision: resolved,
    digest: resolvedDigest(revision.digest, environment, resolved.config, resolved.inputManifest),
  };
}
function callerIsAdmin(db: SqlConnection): boolean {
  const caller = actingCaller();
  // A person with no recorded identity is the loopback profile's owner.
  if (!caller) return true;
  const principal = loadPrincipal(db, caller.kind, caller.id);
  return !!principal && isAdmin({ ...principal, via: 'session' });
}
/**
 * Who may run a protected environment. For now only a signed-in person or the loopback browser: a personal token, a
 * provider token and a machine identity are refused.
 */
export function protectionRefusal(
  db: SqlConnection,
  environment: Environment,
): 'environment_run_person_only' | 'environment_admins_only' | null {
  if (!isProtected(environment)) return null;
  if (!actingPerson()) return 'environment_run_person_only';
  return environment.adminsOnly && !callerIsAdmin(db) ? 'environment_admins_only' : null;
}
/** A protected run states what it expects to run; anything else that changed since the preview refuses it. */
export function requireExpected(environment: Environment, digest: string, expected: string | undefined): void {
  if (expected === undefined) {
    if (isProtected(environment))
      throw refused([
        problem('digest_required', '/expectedDigest', 'A protected environment needs the digest of its preview'),
      ]);
    return;
  }
  if (expected !== digest) throw new StorageError('environment_changed');
}
