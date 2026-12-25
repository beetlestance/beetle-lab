import { validateApi } from '@beetle/contracts/api';
import type { PreviewRunRequest, RunPreview, SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import { machineAddress, problem } from '../../../domain/environments/index.js';
import type { Config, ConfigRequest } from '../../../domain/environments/index.js';
import type { SqlConnection } from './connection.js';
import {
  agentProblems,
  chosenAgent,
  protectionRefusal,
  refused,
  requireChoice,
  resolveRunEnvironment,
} from './run-environment.js';
import type { AgentDefault, ResolvedEnvironment } from './run-environment.js';
import type { RunProblem } from '../../../domain/environments/index.js';
import { allowedLimits, sizeProblems } from './run-sizing.js';
import { actingUser } from './access/attribution.js';
import { demandOf } from './agents/demand.js';
import { environmentDemand } from './run-admission.js';
import { needsStoredSecrets, secretAgentProblems } from './secret-agents.js';
import type { Settings } from './settings.js';
import { prodAddressProblems } from './run-prod.js';
import { snapshotProblems, snapshotRefusalOf } from './snapshot-rule.js';
import { normalizedScope } from './suites.js';
import type { Suites } from './suites.js';

const REFUSALS = {
  environment_run_person_only:
    'A protected environment is run by a signed-in person, or by a service account an owner or admin allowed for it',
  environment_admins_only: 'Only an admin of the organisation may run this environment',
} as const;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Rule = { metric?: unknown; stat?: unknown; operator?: unknown; value?: unknown };

const short = (value: unknown, length: number, fallback: string): string =>
  typeof value === 'string' && value ? value.slice(0, length) : fallback;

function passRules(config: Config): string[] {
  const rules = (config.loadPlan as { slos?: Rule[] } | undefined)?.slos ?? [];
  return rules.slice(0, 128).map((rule) => `${rule.stat} ${rule.metric} ${rule.operator} ${rule.value}`.slice(0, 256));
}
/** The configuration may not be valid yet, so each field is read with care. */
function requests(config: Config): RunPreview['requests'] {
  const list = Array.isArray(config.requests) ? (config.requests as ConfigRequest[]) : [];
  return list
    .slice(0, 64)
    .map((request) => ({
      id: short(request.id, 64, 'request'),
      name: short(request.name, 128, 'request'),
      method: METHODS.find((method) => method === request.method) ?? 'GET',
      path: short(request.path, 4096, '/'),
    }));
}
function requiredLabels(db: SqlConnection, scope: WorkspaceScope, suiteId: string, chosen: boolean): string[] {
  // The suite's label is only a default: a choice replaces it, a workspace's never.
  const ids = chosen ? [scope.workspaceId] : [scope.workspaceId, suiteId];
  const rows = db
    .prepare(`SELECT label FROM agent_requirements WHERE scope_id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids);
  return [...new Set(rows.map((row) => row.label as string))];
}
function filled(resolved: ResolvedEnvironment) {
  const { config } = resolved.revision;
  const target = config.target;
  const address = typeof target === 'string' && !target.includes('${') ? short(target, 4096, '') || null : null;
  return {
    address,
    requests: requests(config),
    files: resolved.resolution.files.slice(0, 64).map(({ name, bytes }) => ({ name, bytes })),
    values: resolved.resolution.values,
    secrets: resolved.resolution.secrets,
    peakRequestsPerSecond: resolved.load?.peakRequestsPerSecond ?? null,
    durationMs: resolved.load?.durationMs ?? 0,
    passRules: passRules(config),
    machineAddress: address !== null && machineAddress(address),
  };
}
function previewSecretProblems(
  db: SqlConnection,
  settings: Settings,
  input: { scope: WorkspaceScope; revision: SuiteRevision; choice: AgentDefault; resolved: ResolvedEnvironment },
): RunProblem[] {
  const { scope, revision, choice, resolved } = input;
  if (!needsStoredSecrets(resolved.revision.config.secrets)) return [];
  const suite = { workspaceId: scope.workspaceId, suiteId: revision.suiteId };
  const demand = environmentDemand(resolved.environment);
  return secretAgentProblems(db, settings, demandOf(db, suite, choice.agent, actingUser(), demand));
}
/** The refusal for size a start with the request's budget and recordings would meet. */
function previewSizeProblems(settings: Settings, request: PreviewRunRequest, config: Config): RunProblem[] {
  const resolved = settings.resolveRun(normalizedScope(request.scope), {});
  const allowed = allowedLimits(resolved, settings.capacity().installation.values.pool);
  return sizeProblems(config, request.recordings, request.budget, allowed);
}
/** What a start in this environment would run, and everything that stops it. Nothing is written. */
export function previewRun(
  db: SqlConnection,
  suites: Suites,
  settings: Settings,
  request: PreviewRunRequest,
): RunPreview {
  const scope = normalizedScope(request.scope);
  suites.workspace(scope);
  const revision: SuiteRevision = suites.getRevision({ scope, id: request.revisionId }, 'omit');
  requireChoice(revision, request.environmentId);
  const resolved = resolveRunEnvironment(db, scope, revision, request.environmentId);
  const { environment } = resolved;
  const choice = chosenAgent(request.runOn, resolved);
  const run = { revision, target: resolved.revision.config.target, type: environment.type };
  const noSnapshot = snapshotRefusalOf(db, { suites, scope, revision }, run.type, run.target);
  const problems = [
    ...resolved.problems,
    ...agentProblems(environment, choice),
    ...prodAddressProblems(db, suites, scope, run),
    ...snapshotProblems(noSnapshot, request.recordings),
    ...previewSecretProblems(db, settings, { scope, revision, choice, resolved }),
  ];
  const refusal = protectionRefusal(db, environment);
  const value: RunPreview = {
    scope,
    revisionId: revision.id,
    environment,
    ...filled(resolved),
    agent: choice.agent,
    agentFrom: choice.from,
    agentLabels: requiredLabels(db, scope, revision.suiteId, choice.agent !== null),
    snapshotRefusal: noSnapshot,
    problems: problems.slice(0, 32),
    refusal: refusal && REFUSALS[refusal],
    // Read only from a plan that resolved, as a start does.
    sizeProblems: problems.length ? [] : previewSizeProblems(settings, request, resolved.revision.config),
    digest: problems.length ? null : resolved.digest,
  };
  const parsed = validateApi('RunPreview', value);
  // What a suite holds is the caller's: a reply it cannot fill refuses this request, and never stops storage.
  if (!parsed.ok)
    throw refused([
      problem('config_invalid', '/config', 'This suite cannot be previewed; change it and save it again'),
    ]);
  return parsed.value;
}
