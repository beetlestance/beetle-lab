import { validateApi } from '@beetle/contracts/api';
import type { PreviewRunRequest, RunPreview, SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import { problem } from '../../../domain/environments/index.js';
import type { RunProblem } from '../../../domain/environments/index.js';
import type { SqlConnection } from './connection.js';
import { requireDatasetRows } from './dataset-rows.js';
import { StorageError } from './protocol.js';
import { protectionRefusal, requireChoice, resolveRunEnvironment } from './run-environment.js';
import { normalizedScope } from './suites.js';
import type { Suites } from './suites.js';

const REFUSALS = {
  environment_run_person_only: 'A protected environment can only be run by a signed-in person for now',
  environment_admins_only: 'Only an owner or admin may run this environment',
} as const;

type Rule = { metric: string; stat: string; operator: string; value: number };
const passRules = (config: SuiteRevision['config']) =>
  (config.loadPlan as { slos: Rule[] }).slos.map((rule) =>
    `${rule.stat} ${rule.metric} ${rule.operator} ${rule.value}`.slice(0, 256),
  );
function agentLabels(db: SqlConnection, scope: WorkspaceScope, suiteId: string, environment: string | null) {
  const required = db
    .prepare('SELECT label FROM agent_requirements WHERE scope_id IN (?,?) ORDER BY scope_kind DESC')
    .all(scope.workspaceId, suiteId)
    .map((row) => row.label as string);
  return [...new Set([...required, ...(environment === null ? [] : [environment])])];
}
function rowProblems(db: SqlConnection, scope: WorkspaceScope, config: SuiteRevision['config']): RunProblem[] {
  try {
    requireDatasetRows(db, scope, config);
    return [];
  } catch (error) {
    if (!(error instanceof StorageError) || error.code !== 'suite_input_rows') throw error;
    return [problem('config_invalid', '/datasets', 'A dataset has too many rows or columns')];
  }
}
/** What a start in this environment would run, and everything that stops it. Nothing is written. */
export function previewRun(db: SqlConnection, suites: Suites, request: PreviewRunRequest): RunPreview {
  const scope = normalizedScope(request.scope);
  suites.workspace(scope);
  const revision = suites.getRevision({ scope, id: request.revisionId }, 'omit');
  requireChoice(revision, request.environmentId);
  const resolved = resolveRunEnvironment(db, scope, revision, request.environmentId);
  const { environment, resolution } = resolved;
  const problems = [...resolved.problems];
  if (!problems.length) problems.push(...rowProblems(db, scope, resolution.config));
  const refusal = protectionRefusal(db, environment);
  const value: RunPreview = {
    scope,
    revisionId: revision.id,
    environment,
    address: resolution.address,
    requests: resolution.requests.map(({ id, name, method, path }) => ({
      id,
      name,
      method: method as RunPreview['requests'][number]['method'],
      path,
    })),
    files: [...resolution.files],
    variables: [...resolution.variables],
    secrets: [...resolution.secrets],
    agentLabels: agentLabels(db, scope, revision.suiteId, environment.agentLabel),
    peakRequestsPerSecond: resolution.load.peakRequestsPerSecond,
    durationMs: resolution.load.durationMs,
    passRules: passRules(resolution.config),
    machineAddress: resolution.machineAddress,
    problems: problems.slice(0, 32),
    refusal: refusal && REFUSALS[refusal],
    digest: problems.length ? null : resolved.digest,
  };
  const parsed = validateApi('RunPreview', value);
  if (!parsed.ok) throw new StorageError('unavailable');
  return parsed.value;
}
