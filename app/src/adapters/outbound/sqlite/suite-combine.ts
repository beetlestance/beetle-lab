import { validateApi } from '@beetle/contracts/api';
import type {
  CombineSuitesRequest,
  Environment,
  Suite,
  SuiteCombination,
  SuiteRevision,
  WorkspaceScope,
} from '@beetle/contracts/api';
import { combineSuites, filePins, literalFiles, parseValues, problem } from '../../../domain/environments/index.js';
import type { Combination, CombineProblem, Config, SuiteFile } from '../../../domain/environments/index.js';
import { requireRule, SemanticError } from '../../../domain/namespaces/index.js';
import { inputManifest } from '../../../domain/suites/index.js';
import { k6ConfigSchema } from '../execution-profiles/index.js';
import type { SqlConnection } from './connection.js';
import { readEnvironment, readWorkspaceValues } from './environments/records.js';
import type { WorkspaceAdditions } from './environments/records.js';
import { storedSecretRefs } from './environments/secrets.js';
import { lower } from './input-values.js';
import { RunRefused } from './protocol.js';
import { addressWarnings, revisionPart } from './suite-environments.js';
import { normalizedScope } from './suites.js';
import type { Suites } from './suites.js';

interface Source {
  readonly suite: Suite;
  readonly revision: SuiteRevision;
  readonly environment: Environment;
  readonly workspace: WorkspaceAdditions;
}
function readSource(
  db: SqlConnection,
  suites: Suites,
  scope: WorkspaceScope,
  asked: CombineSuitesRequest['sources'][number],
): Source {
  const suite = suites.getSuite({ scope, id: asked.suiteId });
  const revisionId = asked.revisionId ?? suite.currentRevisionId;
  // A suite that was never saved has nothing to combine.
  requireRule(revisionId !== null && revisionId !== undefined, 'not_found');
  const revision = suites.getRevision({ scope, id: revisionId }, 'omit');
  requireRule(revision.suiteId === suite.id, 'not_found');
  const environment = readEnvironment(db, scope.organizationId, asked.environmentId);
  const workspace = readWorkspaceValues(db, environment.id, scope.workspaceId);
  return { suite, revision, environment, workspace };
}
function sourceProblems({ suite, revision, environment }: Source): CombineProblem[] {
  const found: CombineProblem[] = [];
  const add = (code: string, message: string) => found.push(problem(code as never, '/sources', message));
  if (environment.archived) add('archived', `${environment.name} is archived`);
  if (revision.environments)
    add('has_environments', `${suite.name} already has environments; only suites without them can be combined`);
  else if (!k6ConfigSchema.validate(revision.config))
    add('config_invalid', `${suite.name} is not a suite this version can run; save it again first`);
  return found;
}
/** Names already taken where the suite will run: inherited values, and every secret's. */
function reservedNames(db: SqlConnection, scope: WorkspaceScope, sources: readonly Source[]): Set<string> {
  return new Set(
    sources.flatMap(({ environment, workspace, revision }) => [
      ...[environment.values, workspace.values].flatMap((text) => parseValues(text).values.map((item) => item.name)),
      ...[...environment.secrets, ...workspace.secrets].map((secret) => secret.name),
      ...((revision.config.secrets ?? []) as { name: string }[]).map((secret) => secret.name),
      ...storedSecretRefs(db, environment.id, scope.workspaceId, null).map((secret) => secret.name),
    ]),
  );
}
type Pin = SuiteRevision['inputManifest'][number];
/** For each input of the copies, the names a value could choose it by: those whose newest upload holds the same. */
function uploadNames(db: SqlConnection, scope: WorkspaceScope, pins: readonly Pin[]): Map<string, SuiteFile[]> {
  const owner = [lower(scope.organizationId), lower(scope.workspaceId)] as const;
  const named = db.prepare(
    `SELECT name FROM input_blobs WHERE organization_id=? AND workspace_id=? AND sha256=? AND bytes=?
     AND state='published' ORDER BY created_at DESC,id DESC LIMIT 16`,
  );
  const newest = db.prepare(
    `SELECT id,sha256,bytes FROM input_blobs WHERE organization_id=? AND workspace_id=? AND name=?
     AND state='published' ORDER BY created_at DESC,id DESC LIMIT 1`,
  );
  const found = new Map<string, SuiteFile[]>();
  for (const { sha256, bytes } of pins) {
    const key = `${sha256}:${bytes}`;
    if (found.has(key)) continue;
    const names = [...new Set(named.all(...owner, sha256, bytes).map((row) => row.name as string))];
    const files = names.flatMap((name) => {
      const row = newest.get(...owner, name);
      if (!row || row.sha256 !== sha256 || Number(row.bytes) !== bytes) return [];
      return [{ name, id: row.id as string, sha256, bytes }];
    });
    found.set(
      key,
      files.sort((left, right) => (left.name < right.name ? -1 : 1)),
    );
  }
  return found;
}
function combined(db: SqlConnection, scope: WorkspaceScope, sources: readonly Source[]): Combination {
  return combineSuites({
    sources: sources.map(({ environment, revision }) => ({
      environment: { id: environment.id, name: environment.name, type: environment.type },
      config: revision.config,
    })),
    reserved: reservedNames(db, scope, sources),
    files: uploadNames(
      db,
      scope,
      sources.flatMap(({ revision }) => revision.inputManifest),
    ),
    secrets: (environmentId) => {
      const { environment, workspace } = sources.find((item) => item.environment.id === environmentId)!;
      const stored = storedSecretRefs(db, environment.id, scope.workspaceId, null);
      return { organization: environment.secrets, workspace: workspace.secrets, stored };
    },
  });
}
interface Checked {
  readonly problems: CombineProblem[];
  readonly warnings: CombineProblem[];
}
/** What saving the proposal would say, without saving it. */
function saveChecks(
  db: SqlConnection,
  suites: Suites,
  scope: WorkspaceScope,
  base: SuiteRevision,
  proposal: NonNullable<Combination['proposal']>,
): Checked {
  const { config, environments } = proposal;
  try {
    const checked = revisionPart(db, { scope, config, sent: environments, previous: undefined })!;
    inputManifest(literalFiles(config), filePins(checked.part.files));
    const revision = { ...base, config: config as Config, environments: checked.part };
    return { problems: [], warnings: [...checked.warnings, ...addressWarnings(db, suites, scope, revision)] };
  } catch (error) {
    if (error instanceof RunRefused) return { problems: [...error.problems], warnings: [] };
    if (!(error instanceof SemanticError)) throw error;
    const message = 'A save would refuse the combined suite: it has too many input files, or is not valid';
    return { problems: [problem('config_invalid', '/config', message)], warnings: [] };
  }
}
/** A required agent label belongs to a suite, not to its configuration, so combining cannot carry it. */
function labelWarnings(db: SqlConnection, sources: readonly Source[]): CombineProblem[] {
  const find = db.prepare('SELECT label FROM agent_requirements WHERE scope_id=?');
  const labels = sources.map(({ suite }) => (find.get(suite.id)?.label as string | undefined) ?? null);
  if (new Set(labels).size === 1 && labels[0] === null) return [];
  const each = sources.map((source, index) => `${source.suite.name}: ${labels[index] ?? 'none'}`).join('; ');
  const message = `Required agent labels stay with their suites (${each}). Set the one you need on the saved suite`;
  return [{ code: 'agent_label', path: '/sources', message: message.slice(0, 300) }];
}
const described = ({ suite, revision, environment }: Source): SuiteCombination['sources'][number] => ({
  suiteId: suite.id,
  suiteName: suite.name,
  suiteVersion: suite.version,
  folderId: suite.folderId,
  revisionId: revision.id,
  currentRevisionId: suite.currentRevisionId!,
  environmentId: environment.id,
});
function answer(
  db: SqlConnection,
  suites: Suites,
  scope: WorkspaceScope,
  sources: readonly Source[],
): Omit<SuiteCombination, 'scope' | 'sources'> {
  const nothing = { proposal: null, differences: [], differencesTotal: 0, files: [], warnings: [] };
  const refused = sources.flatMap(sourceProblems);
  if (refused.length) return { ...nothing, problems: refused.slice(0, 32) };
  const found = combined(db, scope, sources);
  const { proposal, differences, differencesTotal, files } = found;
  const rest = { differences, differencesTotal, files };
  if (!proposal) return { ...nothing, ...rest, problems: found.problems };
  const checked = saveChecks(db, suites, scope, sources[0]!.revision, proposal);
  if (checked.problems.length) return { ...nothing, ...rest, problems: checked.problems.slice(0, 32) };
  return {
    ...rest,
    proposal: { engineId: 'k6', configVersion: 1, ...proposal },
    problems: [],
    warnings: [...labelWarnings(db, sources), ...checked.warnings].slice(0, 32),
  };
}
/** One suite with environments proposed from copies of it. Nothing is written. */
export function combineCopies(db: SqlConnection, suites: Suites, request: CombineSuitesRequest): SuiteCombination {
  const scope = normalizedScope(request.scope);
  suites.workspace(scope);
  const distinct = (values: string[]) => new Set(values.map(lower)).size === values.length;
  requireRule(distinct(request.sources.map((source) => source.suiteId)));
  requireRule(distinct(request.sources.map((source) => source.environmentId)));
  const sources = request.sources.map((asked) => readSource(db, suites, scope, asked));
  const value: SuiteCombination = {
    scope,
    sources: sources.map(described),
    ...(answer(db, suites, scope, sources) as Omit<SuiteCombination, 'scope' | 'sources'>),
  };
  const parsed = validateApi('SuiteCombination', value);
  // What a suite holds is the caller's: a reply it cannot fill refuses this request, and never stops storage.
  if (!parsed.ok)
    throw new RunRefused([problem('config_invalid', '/config', 'These suites cannot be combined as they are')]);
  return parsed.value;
}
