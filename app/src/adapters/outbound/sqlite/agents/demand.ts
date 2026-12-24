import type { Run } from '@beetle/contracts/api';
import { allows, roleIn } from '../../../../domain/access/index.js';
import type { AgentChoice, AgentDemand } from '../../../../domain/runs/agent-choice.js';
import { allowsAgent } from '../../../../domain/runs/agent-choice.js';
import { keepsPersonalAgentsOut } from '../../../../domain/environments/index.js';
import type { EnvironmentSettings } from '../../../../domain/environments/index.js';
import { loadPrincipal } from '../access/common.js';
import { actingUser } from '../access/attribution.js';
import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';

export interface SuiteOfRun {
  readonly workspaceId: string;
  readonly suiteId: string;
}
export interface EnvironmentDemand {
  /** Prod, and stage unless an administrator allowed it: never a personal agent. */
  readonly personalForbidden: boolean;
}
const NO_ENVIRONMENT: EnvironmentDemand = { personalForbidden: false };
/**
 * What the environment of a stored run asks of its agent: the version the run was made with and the one now, so that
 * an administrator taking the permission away also stops a queued run.
 */
function storedEnvironment(db: SqlConnection, id: unknown, version: unknown): EnvironmentDemand {
  if (typeof id !== 'string') return NO_ENVIRONMENT;
  const rows = db
    .prepare(
      `SELECT v.document_json FROM environment_versions v JOIN environments e ON e.id=v.environment_id
       WHERE v.environment_id=? AND v.version IN (?,e.version)`,
    )
    .all(id, version as number);
  // Nothing personal may take a run whose environment cannot be read.
  if (!rows.length) return { personalForbidden: true };
  const settings = rows.map((row) => JSON.parse(row.document_json as string) as EnvironmentSettings);
  return { personalForbidden: settings.some(keepsPersonalAgentsOut) };
}
/** The person, if they are active and may still start runs in the workspace. */
function mayRun(db: SqlConnection, userId: string | null, workspaceId: string): string | null {
  const principal = userId === null ? null : loadPrincipal(db, 'user', userId);
  return principal && allows(roleIn({ ...principal, via: 'session' }, workspaceId), 'write') ? principal.id : null;
}
/** A workspace is created with them off; an administrator allows them. */
export function personalAgentsAllowed(db: SqlConnection, workspaceId: string): boolean {
  return !db.prepare('SELECT 1 FROM personal_agents_off WHERE workspace_id=?').get(workspaceId.toLowerCase());
}
export function demandOf(
  db: SqlConnection,
  suite: SuiteOfRun,
  choice: AgentChoice | null,
  userId: string | null,
  environment: EnvironmentDemand = NO_ENVIRONMENT,
): AgentDemand {
  const workspaceId = suite.workspaceId.toLowerCase();
  const labels = db
    .prepare('SELECT scope_kind,label FROM agent_requirements WHERE scope_id IN (?,?)')
    .all(workspaceId, suite.suiteId.toLowerCase());
  const label = (kind: string) => (labels.find((row) => row.scope_kind === kind)?.label as string | undefined) ?? null;
  return {
    choice,
    workspaceLabel: label('workspace'),
    suiteLabel: label('suite'),
    // Only a run that names an agent can reach a personal one.
    person: choice?.kind === 'agent' ? mayRun(db, userId, workspaceId) : null,
    personalAllowed: !environment.personalForbidden && personalAgentsAllowed(db, workspaceId),
  };
}
const storedChoice = (value: unknown): AgentChoice | null =>
  typeof value === 'string' ? (JSON.parse(value) as AgentChoice) : null;

/** A stored run's demand, as of now. */
export function runDemand(db: SqlConnection, runId: string): AgentDemand {
  const row = db
    .prepare(
      `SELECT r.workspace_id,r.suite_id,r.run_on_json,r.environment_id,r.environment_version,a.principal_id user_id
       FROM runs r
       LEFT JOIN access_attribution a ON a.resource_kind='run' AND a.resource_id=r.id AND a.principal_kind='user'
       WHERE r.id=?`,
    )
    .get(runId);
  if (!row) throw new StorageError('unavailable');
  return demandOf(
    db,
    { workspaceId: row.workspace_id as string, suiteId: row.suite_id as string },
    storedChoice(row.run_on_json),
    (row.user_id as string | null) ?? null,
    storedEnvironment(db, row.environment_id, row.environment_version),
  );
}

/** A personal agent takes only its owner's runs, and only where personal agents are allowed. */
function requireOwnAgent(ownerUserId: string | null, demand: AgentDemand): void {
  if (ownerUserId === null) return;
  if (ownerUserId !== demand.person) throw new StorageError('agent_not_allowed');
  if (!demand.personalAllowed) throw new StorageError('personal_agents_off');
}
/**
 * The choice a new run keeps, refused here when the person may not use the agent they named. An agent that is offline
 * or paused is accepted: the run waits for it and says so.
 */
export function chooseAgent(
  db: SqlConnection,
  suite: SuiteOfRun,
  asked: Run['runOn'] | AgentChoice,
  environment: EnvironmentDemand = NO_ENVIRONMENT,
): Run['runOn'] {
  if (!asked) return undefined;
  if (asked.kind !== 'agent') return asked;
  const agentId = asked.agentId.toLowerCase();
  const row = db
    .prepare('SELECT name,labels_json,owner_user_id FROM agents WHERE id=? AND revoked_at IS NULL')
    .get(agentId);
  if (!row) throw new StorageError('agent_not_allowed');
  const agent = {
    id: agentId,
    ownerUserId: (row.owner_user_id as string | null) ?? null,
    labels: JSON.parse(row.labels_json as string) as string[],
  };
  const demand = demandOf(db, suite, { kind: 'agent', agentId }, actingUser(), environment);
  if (agent.ownerUserId !== null && environment.personalForbidden) throw new StorageError('environment_personal_agent');
  requireOwnAgent(agent.ownerUserId, demand);
  if (!allowsAgent(agent, demand)) throw new StorageError('agent_label_required');
  return { kind: 'agent', agentId, agentName: row.name as string };
}
