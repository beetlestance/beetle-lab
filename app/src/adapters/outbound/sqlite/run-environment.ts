import type {
  Environment,
  RunEnvironment,
  RunOnRequest,
  RunPreview,
  SuiteRevision,
  WorkspaceScope,
} from '@beetle/contracts/api';
import { K6_INPUT_TOTAL_BYTES, k6InputBytes } from '@beetle/contracts/engine-config/k6';
import { digestMutationIntent } from '../../../application/namespaces/index.js';
import { limitProblems, planLoad, problem, resolveEnvironment } from '../../../domain/environments/index.js';
import type { Config, PlanLoad, Resolution, RunProblem } from '../../../domain/environments/index.js';
import { organizationRole } from '../../../domain/access/index.js';
import { isProtected } from '../../../domain/environments/index.js';
import { k6ConfigSchema, k6DraftSchema } from '../execution-profiles/index.js';
import { actingCaller, actingPerson, actingServiceAccount } from './access/attribution.js';
import { loadPrincipal } from './access/common.js';
import type { SqlConnection } from './connection.js';
import { requireDatasetRows } from './dataset-rows.js';
import { personKey } from './environments/person.js';
import { storedSecretRefs } from './environments/secrets.js';
import { readEnvironment, readPersonValues, readWorkspaceValues } from './environments/records.js';
import type { PersonAdditions } from './environments/records.js';
import { sha256 } from './input-values.js';
import { accountMayRun } from './access/environments.js';
import { RunRefused, StorageError } from './protocol.js';

type Scope = WorkspaceScope;
export const refused = (problems: readonly RunProblem[]) => new RunRefused(problems.slice(0, 32));

/** Of exactly the configuration a run has and the environment version it came from: what a protected retry names. */
export function configDigest(
  revisionDigest: string,
  environment: { id: string; version: number } | null,
  config: SuiteRevision['config'],
  inputManifest: SuiteRevision['inputManifest'],
): string {
  const at = environment ? { id: environment.id, version: environment.version } : null;
  return digestMutationIntent({ kind: 'resolvedRun', revisionDigest, environment: at, config, inputManifest }, sha256);
}
/** What the preview shows and a run must still match: the configuration, where values came from and the default agent. */
function previewDigest(resolved: Omit<ResolvedEnvironment, 'digest'>, revisionDigest: string): string {
  const { resolution, environment, person, revision } = resolved;
  return digestMutationIntent(
    {
      kind: 'previewRun',
      run: configDigest(revisionDigest, environment, revision.config, revision.inputManifest),
      values: resolution.values,
      agent: person?.agent ?? environment.agent,
    },
    sha256,
  );
}
export interface ResolvedEnvironment {
  readonly environment: Environment;
  readonly run: RunEnvironment;
  readonly resolution: Resolution;
  /** The starting person's own additions, in a local environment only. */
  readonly person: PersonAdditions | null;
  readonly problems: RunProblem[];
  /** The revision with its configuration and manifest replaced by the resolved ones: what a run is made from. */
  readonly revision: SuiteRevision;
  readonly load: PlanLoad | null;
  readonly digest: string;
}

/** A suite with environments needs one named, and one without refuses one. */
export function requireChoice(revision: SuiteRevision, environmentId: string | undefined): void {
  if (revision.environments && environmentId === undefined)
    throw refused([problem('not_listed', '/environmentId', 'Choose an environment; this suite has environments')]);
  if (!revision.environments && environmentId !== undefined)
    throw refused([problem('not_listed', '/environmentId', 'This suite has no environments')]);
}
function rowProblems(db: SqlConnection, scope: Scope, config: Config): RunProblem[] {
  try {
    requireDatasetRows(db, scope, config);
    return [];
  } catch (error) {
    if (!(error instanceof StorageError) || error.code !== 'suite_input_rows') throw error;
    return [problem('config_invalid', '/datasets', 'A dataset has too many rows or columns')];
  }
}
/** The configuration against a schema, each fault named by its field. */
function schemaProblems(
  schema: Pick<typeof k6ConfigSchema, 'validate' | 'issues'>,
  config: Config,
  fault: string,
): RunProblem[] {
  if (schema.validate(config)) return [];
  const issues = schema.issues(config).slice(0, 8);
  if (!issues.length) return [problem('config_invalid', '/config', `/ ${fault}`)];
  return issues.map(({ path, code }) =>
    problem('config_invalid', `/config${path}`, `${path || '/'} ${code === 'required' ? 'is missing' : fault}`),
  );
}
/** The most secrets one configuration names; organisation and workspace together may hold more references. */
const SECRET_NAMES = 64;
/** What can be judged of a shared setup before any value is known. */
export function shapeProblems(config: Config): RunProblem[] {
  if (Array.isArray(config.secrets) && config.secrets.length > SECRET_NAMES)
    return [problem('config_invalid', '/config/secrets', `A suite may name at most ${SECRET_NAMES} secrets`)];
  return schemaProblems(k6DraftSchema, config, 'is not valid in a suite');
}
/** What the engine itself would refuse, and the environment's limits, on a configuration with every value filled. */
export function filledProblems(
  db: SqlConnection,
  scope: Scope,
  config: Config,
  limits: Environment['limits'],
): { problems: RunProblem[]; load: PlanLoad | null } {
  const invalid = schemaProblems(k6ConfigSchema, config, 'is not valid once the values are filled in');
  if (invalid.length) return { problems: invalid, load: null };
  if (k6InputBytes(config) > K6_INPUT_TOTAL_BYTES) {
    const message = 'Input files of one run may add up to 32 MiB at most';
    return { problems: [problem('config_invalid', '/datasets', message)], load: null };
  }
  const load = planLoad(config);
  return { problems: [...rowProblems(db, scope, config), ...limitProblems(load, limits)], load };
}
/** The one environment resolution behind run creation, preview and export. */
export function resolveRunEnvironment(
  db: SqlConnection,
  scope: Scope,
  revision: SuiteRevision,
  environmentId: string,
): ResolvedEnvironment {
  const environment = readEnvironment(db, scope.organizationId, environmentId);
  const workspace = readWorkspaceValues(db, environment.id, scope.workspaceId);
  const who = environment.type === 'local' ? personKey() : null;
  const person = who ? readPersonValues(db, environment.id, who) : null;
  const resolution = resolveEnvironment({
    config: revision.config,
    part: revision.environments!,
    environment,
    levels: { organization: environment.values, workspace: workspace.values, person: person?.values ?? '' },
    secrets: {
      organization: environment.secrets,
      workspace: workspace.secrets,
      stored: storedSecretRefs(db, environment.id, scope.workspaceId, who),
    },
    shape: shapeProblems,
  });
  const archived = environment.archived
    ? [problem('archived', '/environmentId', `${environment.name} is archived`)]
    : [];
  const checked = resolution.problems.length
    ? { problems: resolution.problems, load: null }
    : filledProblems(db, scope, resolution.config, environment.limits);
  const { id, version, name, type } = environment;
  const resolved = {
    environment,
    run: { id, version, name, type },
    resolution,
    person,
    problems: [...archived, ...checked.problems],
    revision: { ...revision, config: resolution.config, inputManifest: resolution.inputManifest },
    load: checked.load,
  };
  return { ...resolved, digest: previewDigest(resolved, revision.digest) };
}

export interface AgentDefault {
  readonly agent: RunOnRequest | null;
  readonly from: RunPreview['agentFrom'];
}
/** What was asked for, else in local the person's own default, else the environment's. */
export function chosenAgent(
  asked: RunOnRequest | undefined,
  resolved: Pick<ResolvedEnvironment, 'person' | 'environment'>,
): AgentDefault {
  if (asked) return { agent: asked, from: 'request' };
  if (resolved.person?.agent) return { agent: resolved.person.agent, from: 'person' };
  const agent = resolved.environment.agent;
  return { agent, from: agent ? 'environment' : 'none' };
}
/** A local address means whichever machine the agent is on, so the run has to say which. */
export function agentProblems(environment: Environment, { agent }: AgentDefault): RunProblem[] {
  if (environment.type !== 'local' || (agent && agent.kind !== 'any')) return [];
  const message = 'A local run must name an agent or a label: the address means whichever machine the agent is on';
  return [problem('agent_required', '/runOn', message)];
}
/** The Owner, an installation Admin or an Admin of the environment's organisation. */
function callerIsAdmin(db: SqlConnection, organizationId: string): boolean {
  const caller = actingCaller();
  // A person with no recorded identity is the loopback profile's owner.
  if (!caller) return true;
  const principal = loadPrincipal(db, caller.kind, caller.id);
  return !!principal && organizationRole({ ...principal, via: 'session' }, organizationId) === 'admin';
}
/**
 * Who may run an environment. A protected one takes a signed-in person or the loopback browser, and, to start a run
 * or preview it, a service account allowed that environment (decision 094). A personal token, a sign-in connection,
 * a person's provider token, an unrecognised caller and any retry by a machine are refused. `adminsOnly` holds for
 * every caller.
 */
export function protectionRefusal(
  db: SqlConnection,
  environment: Environment,
  use: 'start' | 'retry' = 'start',
): 'environment_run_person_only' | 'environment_admins_only' | null {
  if (isProtected(environment) && !actingPerson()) {
    const account = use === 'start' ? actingServiceAccount() : null;
    if (account === null || !accountMayRun(db, account, environment.id)) return 'environment_run_person_only';
  }
  return environment.adminsOnly && !callerIsAdmin(db, environment.scope.organizationId)
    ? 'environment_admins_only'
    : null;
}
/** A protected run states what it expects to run; anything that changed since refuses it. */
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
