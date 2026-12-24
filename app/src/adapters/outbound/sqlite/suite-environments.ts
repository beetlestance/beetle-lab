import { storedSecretRefs } from './environments/secrets.js';
import { RUNNER_MAXIMUM_CONFIG_BYTES } from '@beetle/contracts';
import type { SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import {
  fillText,
  isProtected,
  mergeValues,
  partIssues,
  problem,
  prunedPart,
  resolveEnvironment,
  unchosenWrites,
  usableShape,
} from '../../../domain/environments/index.js';
import type { Config, RunProblem, SuiteFile } from '../../../domain/environments/index.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import type { SqlConnection } from './connection.js';
import { listEnvironments, readEnvironment, readWorkspaceValues } from './environments/records.js';
import { lower } from './input-values.js';
import { filledProblems, refused, shapeProblems } from './run-environment.js';
import { prodAddressProblems } from './run-prod.js';
import type { SuiteSource } from './run-prod.js';

type Part = NonNullable<SuiteRevision['environments']>;
type Entry = Part['environments'][number];

/** An environment the suite newly names must be one of this organization's, and not archived. */
function supported(db: SqlConnection, scope: WorkspaceScope, part: Part, previous: Part | undefined) {
  const kept = new Set(previous?.environments.map((entry) => lower(entry.environmentId)));
  return part.environments.map((entry) => {
    const environment = readEnvironment(db, scope.organizationId, entry.environmentId);
    requireRule(!environment.archived || kept.has(environment.id), 'conflict');
    const workspace = readWorkspaceValues(db, environment.id, scope.workspaceId);
    return { entry, environment, workspace };
  });
}
type Supported = ReturnType<typeof supported>[number];

const FILE_VARIABLE = /^\$\{([A-Z][A-Z0-9_]{0,63})\}$/;
/** The values that sit where a file is expected, in one environment. */
function fileNames(config: Config, { entry, environment, workspace }: Supported): string[] {
  const datasets = (config.datasets ?? []) as { input?: unknown }[];
  const requests = (config.requests ?? []) as { body?: { input?: unknown } }[];
  const fields = [...datasets.map((item) => item.input), ...requests.map((item) => item.body?.input)];
  const levels = { organization: environment.values, workspace: workspace.values, suite: entry.values, person: '' };
  const values = mergeValues(levels);
  return fields.flatMap((field) => {
    if (typeof field !== 'string' || !FILE_VARIABLE.test(field)) return [];
    const name = fillText(field, values);
    return name === field ? [] : [name];
  });
}
/** Every file a value names is pinned by the revision: the newest upload of that name. */
function pinnedFiles(db: SqlConnection, scope: WorkspaceScope, names: ReadonlySet<string>): SuiteFile[] {
  const find = db.prepare(
    `SELECT id,sha256,bytes FROM input_blobs WHERE organization_id=? AND workspace_id=? AND name=?
     AND state='published' ORDER BY created_at DESC,id DESC LIMIT 1`,
  );
  return [...names].sort().flatMap((name) => {
    const row = find.get(lower(scope.organizationId), lower(scope.workspaceId), name);
    return row ? [{ name, id: row.id as string, sha256: row.sha256 as string, bytes: Number(row.bytes) }] : [];
  });
}
/** What refuses the save; everything else only refuses a run, and is told as a warning. */
const BLOCKING = new Set<RunProblem['code']>([
  'config_invalid',
  'no_requests',
  'write_needs_only',
  'rate_limit',
  'rate_unbounded',
  'duration_limit',
]);
interface Check {
  readonly db: SqlConnection;
  readonly scope: WorkspaceScope;
  readonly config: Config;
  readonly part: Part;
}
function checkOne(
  { db, scope, config, part }: Check,
  { environment, workspace }: Supported,
): { problems: RunProblem[]; bytes: number } {
  const resolution = resolveEnvironment({
    config,
    part,
    environment,
    levels: { organization: environment.values, workspace: workspace.values, person: '' },
    // A save knows the shared secrets only; a person's own are judged when they start a run.
    secrets: {
      organization: environment.secrets,
      workspace: workspace.secrets,
      stored: storedSecretRefs(db, environment.id, scope.workspaceId, null),
    },
  });
  // With a value or file still to come, the configuration cannot be checked whole.
  const complete = !resolution.problems.some((item) => ['value_missing', 'file_missing'].includes(item.code));
  const blocked = resolution.problems.some((item) => BLOCKING.has(item.code));
  // Without them, what was filled and what was left is still held to the shape.
  const filled = blocked
    ? []
    : complete
      ? filledProblems(db, scope, resolution.config, environment.limits).problems
      : shapeProblems(resolution.config);
  const problems = [...resolution.problems, ...filled].map((item) =>
    problem(item.code, `/environments/${environment.name}${item.path}`, `${environment.name}: ${item.message}`),
  );
  return { problems, bytes: resolution.bytes };
}
/** One save fills the suite once for each environment; this much of it at most. */
const SAVE_BYTES = 8 * RUNNER_MAXIMUM_CONFIG_BYTES;
function checkEach(check: Check, environments: readonly Supported[]): RunProblem[] {
  const found: RunProblem[] = [];
  let bytes = 0;
  for (const item of environments) {
    if (item.environment.archived) continue;
    const one = checkOne(check, item);
    bytes += one.bytes;
    if (bytes > SAVE_BYTES) {
      const message = `Filled in for its environments the suite is larger than ${SAVE_BYTES} bytes; use fewer environments or shorter values`;
      throw refused([problem('config_invalid', '/environments', message)]);
    }
    found.push(...one.problems);
  }
  return found;
}
export interface CheckedPart {
  readonly part: Part;
  readonly warnings: RunProblem[];
}
/** Saving resolves the suite in each environment it supports, naming the environment and field of each problem. */
function checked(check: Check, environments: readonly Supported[]): RunProblem[] {
  const found = checkEach(check, environments);
  const prod = environments.some(({ environment }) => environment.type === 'prod');
  const writes = prod && usableShape(check.config) ? unchosenWrites(check.config, check.part.only) : [];
  // Each prod environment names the same unchosen writes again; the suite says each once.
  const said = (code: RunProblem['code']) => code === 'write_needs_only' && writes.length > 0;
  const blocking = [...writes, ...found.filter((item) => BLOCKING.has(item.code) && !said(item.code))];
  if (blocking.length) throw refused(blocking);
  return found;
}
/**
 * The environment part of a new revision: what was sent, nothing when `null` was sent, and otherwise the current
 * revision's part without what the new shared setup no longer has.
 */
function sentPart(config: Config, sent: Part | null | undefined, previous: Part | undefined): Part | undefined {
  if (sent === null) return undefined;
  if (sent === undefined) return previous && prunedPart(config, previous);
  requireRule(partIssues(config, sent).length === 0);
  return sent;
}
function canonical(part: Part, files: SuiteFile[]): Part {
  const environments = part.environments.map((entry): Entry => ({
    environmentId: lower(entry.environmentId),
    values: entry.values,
  }));
  return { environments, ...(part.only ? { only: part.only } : {}), ...(files.length ? { files } : {}) };
}
export interface PartRequest {
  readonly scope: WorkspaceScope;
  readonly config: Config;
  readonly sent: Part | null | undefined;
  readonly previous: Part | undefined;
}
export function revisionPart(db: SqlConnection, request: PartRequest): CheckedPart | undefined {
  const { scope, config, previous } = request;
  const sent = sentPart(config, request.sent, previous);
  if (!sent) return undefined;
  const broken = shapeProblems(config);
  if (broken.length) throw refused(broken);
  requireRule(usableShape(config));
  const environments = supported(db, scope, sent, previous);
  const names = new Set(environments.flatMap((item) => fileNames(config, item)));
  const part = canonical(sent, pinnedFiles(db, scope, names));
  const warnings = checked({ db, scope, config, part }, environments);
  return { part, warnings };
}
/** A prod address is only a warning at a save: a run is where it is refused. */
export function addressWarnings(
  db: SqlConnection,
  suites: SuiteSource,
  scope: WorkspaceScope,
  revision: SuiteRevision,
): RunProblem[] {
  const part = revision.environments!;
  const prod = listEnvironments(db, scope.organizationId).filter(isProtected);
  if (!prod.length) return [];
  return part.environments.flatMap((entry) => {
    const environment = readEnvironment(db, scope.organizationId, entry.environmentId);
    const workspace = readWorkspaceValues(db, environment.id, scope.workspaceId).values;
    const levels = { organization: environment.values, workspace, suite: entry.values, person: '' };
    const target = fillText(String(revision.config.target), mergeValues(levels));
    const found = prodAddressProblems(db, suites, scope, { revision, target, type: environment.type });
    return found.map((item) => problem(item.code, item.path, `${environment.name}: ${item.message}`));
  });
}
