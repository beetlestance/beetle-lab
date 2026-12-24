import type { Offer } from '@beetle/contracts';
import type {
  CreateRunRequest,
  Environment,
  Run,
  RunEnvironment,
  RunOnRequest,
  SuiteRevision,
  WorkspaceScope,
} from '@beetle/contracts/api';
import {
  keepsPersonalAgentsOut,
  limitProblems,
  planLoad,
  problem,
  secretAddressProblems,
  headerSecretProblems,
} from '../../../domain/environments/index.js';
import type { RunProblem, RunValue } from '../../../domain/environments/index.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import type { EnvironmentDemand } from './agents/demand.js';
import type { SqlConnection } from './connection.js';
import { readEnvironment } from './environments/records.js';
import { storedSecretRefs } from './environments/secrets.js';
import { needsStoredSecrets } from './secret-agents.js';
import { StorageError } from './protocol.js';
import {
  agentProblems,
  chosenAgent,
  configDigest,
  protectionRefusal,
  refused,
  requireChoice,
  requireExpected,
  resolveRunEnvironment,
} from './run-environment.js';
import type { ResolvedEnvironment } from './run-environment.js';
import { prodAddressProblems } from './run-prod.js';
import { storedJson } from './stored-values.js';
import type { Suites } from './suites.js';

export const environmentDemand = (environment: Environment): EnvironmentDemand => ({
  personalForbidden: keepsPersonalAgentsOut(environment),
});

function requireAllowed(db: SqlConnection, environment: Environment, use: 'start' | 'retry'): void {
  const refusal = protectionRefusal(db, environment, use);
  if (refusal) throw new StorageError(refusal);
}
export interface Bound extends ResolvedEnvironment {
  /** The agent choice the run is made with. */
  readonly agent: RunOnRequest | null;
}
/** A suite without environments has only the agent's own bindings: nothing Lab stores. */
function plainSecretProblems(config: SuiteRevision['config']): RunProblem[] {
  const problems = secretAddressProblems(config);
  if (needsStoredSecrets(config.secrets))
    problems.push(problem('config_invalid', '/config/secrets', 'Only an environment can hold a secret Lab stores'));
  return problems;
}
type Named = { name: string; provider: string; locator: string; version?: string };
/** A copied configuration names the secrets it was made with; each must still be there, for the same address. */
function copiedSecretProblems(
  db: SqlConnection,
  scope: WorkspaceScope,
  environmentId: string,
  config: SuiteRevision['config'],
): RunProblem[] {
  if (!needsStoredSecrets(config.secrets)) return [];
  const stored = storedSecretRefs(db, environmentId, scope.workspaceId, null);
  const unfit = stored.filter((item) => !item.singleLine).map((item) => item.id);
  const inHeaders = (config.secrets as Named[]).filter((secret) => unfit.includes(secret.locator));
  const headers = headerSecretProblems(
    config,
    inHeaders.map((secret) => secret.name),
  );
  const gone = (config.secrets as Named[])
    .filter((secret) => secret.provider === 'lab')
    .filter(({ locator, version }) => {
      const found = stored.find((item) => item.id === locator);
      return !found?.readable || version?.slice(version.indexOf('@') + 1) !== found.destination;
    })
    .map(({ name }) => {
      const message = `Secret ${name} was deleted, moved to another address or cannot be read: start a new run`;
      return problem('secret_unavailable', `/secrets/${name}`, message);
    });
  return [...gone, ...headers];
}
/** The environment a new run is made for, or nothing for a suite without environments. */
export function admitEnvironment(
  db: SqlConnection,
  suites: Suites,
  scope: WorkspaceScope,
  revision: SuiteRevision,
  request: CreateRunRequest,
): Bound | undefined {
  requireChoice(revision, request.environmentId);
  if (request.environmentId === undefined) {
    requireRule(request.expectedDigest === undefined);
    const run = { revision, target: revision.config.target, type: null };
    const problems = [...plainSecretProblems(revision.config), ...prodAddressProblems(db, suites, scope, run)];
    if (problems.length) throw refused(problems);
    return undefined;
  }
  const resolved = resolveRunEnvironment(db, scope, revision, request.environmentId);
  const { environment } = resolved;
  requireAllowed(db, environment, 'start');
  const choice = chosenAgent(request.runOn, resolved);
  const run = { revision, target: resolved.revision.config.target, type: environment.type };
  const problems = [
    ...resolved.problems,
    ...agentProblems(environment, choice),
    ...prodAddressProblems(db, suites, scope, run),
  ];
  if (problems.length) throw refused(problems);
  requireExpected(environment, resolved.digest, request.expectedDigest);
  return { ...resolved, agent: choice.agent };
}

export interface Retried {
  readonly config: SuiteRevision['config'];
  readonly inputManifest: SuiteRevision['inputManifest'];
  readonly environment: RunEnvironment;
  readonly values: readonly RunValue[];
  readonly demand: EnvironmentDemand;
  readonly asked: Run['runOn'] | RunOnRequest | null;
}
export function storedRunValues(db: SqlConnection, runId: string): RunValue[] {
  const row = db.prepare('SELECT environment_values_json FROM runs WHERE id=?').get(runId);
  const text = row?.environment_values_json;
  return typeof text === 'string' ? (storedJson(text) as RunValue[]) : [];
}
/** Local values and agents are the person's own, so a retry there resolves again with whoever retries. */
function retryLocal(db: SqlConnection, suites: Suites, source: Run, saved: SuiteRevision): Retried {
  const resolved = resolveRunEnvironment(db, source.scope, saved, source.environment!.id);
  const { environment } = resolved;
  const own = chosenAgent(undefined, resolved);
  const asked = own.agent ?? source.runOn ?? null;
  const run = { revision: saved, target: resolved.revision.config.target, type: environment.type };
  const problems = [
    ...resolved.problems,
    ...agentProblems(environment, { agent: asked as RunOnRequest | null, from: own.from }),
    ...prodAddressProblems(db, suites, source.scope, run),
  ];
  if (problems.length) throw refused(problems);
  return {
    config: resolved.revision.config,
    inputManifest: resolved.revision.inputManifest,
    environment: resolved.run,
    values: resolved.resolution.values,
    demand: environmentDemand(environment),
    asked,
  };
}
/** Stage and prod copy the source run's configuration and environment version (decision 050). */
function retryCopy(
  db: SqlConnection,
  suites: Suites,
  source: Run,
  saved: SuiteRevision,
  checks: { current: Environment; expected: string | undefined },
): Retried {
  const made = source.environment!;
  const row = db
    .prepare('SELECT offer_json FROM attempts WHERE id=? AND run_id=?')
    .get(source.activeAttemptId, source.id);
  if (typeof row?.offer_json !== 'string') throw new StorageError('unavailable');
  const offer = storedJson(row.offer_json) as Offer;
  const run = { revision: saved, target: offer.config.target, type: checks.current.type };
  // The configuration is the old one; the limits and the prod addresses are today's.
  const problems = [
    ...secretAddressProblems(offer.config),
    ...copiedSecretProblems(db, source.scope, checks.current.id, offer.config),
    ...limitProblems(planLoad(offer.config), checks.current.limits),
    ...prodAddressProblems(db, suites, source.scope, run),
  ];
  if (problems.length) throw refused(problems);
  requireExpected(
    checks.current,
    configDigest(source.revisionDigest, made, offer.config, offer.inputs),
    checks.expected,
  );
  const then = readEnvironment(db, source.scope.organizationId, made.id, made.version);
  const demand = environmentDemand(checks.current);
  return {
    config: offer.config,
    inputManifest: offer.inputs,
    environment: made,
    values: storedRunValues(db, source.id),
    demand: { personalForbidden: demand.personalForbidden || environmentDemand(then).personalForbidden },
    asked: source.runOn,
  };
}
/** Who may retry, and whether the environment still takes runs, is judged by the environment as it is now. */
export function retryEnvironment(
  db: SqlConnection,
  suites: Suites,
  source: Run,
  saved: SuiteRevision,
  expected: string | undefined,
): Retried {
  const current = readEnvironment(db, source.scope.organizationId, source.environment!.id);
  if (current.archived) throw refused([problem('archived', '/environmentId', `${current.name} is archived`)]);
  requireAllowed(db, current, 'retry');
  if (current.type === 'local') return retryLocal(db, suites, source, saved);
  return retryCopy(db, suites, source, saved, { current, expected });
}
