import type { Run } from '@beetle/contracts/api';
import { allows, roleIn } from '../../../../domain/access/index.js';
import type { AgentChoice, AgentDemand } from '../../../../domain/runs/agent-choice.js';
import { allowsAgent } from '../../../../domain/runs/agent-choice.js';
import { loadPrincipal } from '../access/common.js';
import { actingUser } from '../access/attribution.js';
import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';

export interface SuiteOfRun {
  readonly workspaceId: string;
  readonly suiteId: string;
}
/** The person, if they are active and may still start runs in the workspace. */
function mayRun(db: SqlConnection, userId: string | null, workspaceId: string): string | null {
  const principal = userId === null ? null : loadPrincipal(db, 'user', userId);
  return principal && allows(roleIn({ ...principal, via: 'session' }, workspaceId), 'write') ? principal.id : null;
}
/** On unless an administrator switched it off for the workspace. */
export function personalAgentsAllowed(db: SqlConnection, workspaceId: string): boolean {
  return !db.prepare('SELECT 1 FROM personal_agents_off WHERE workspace_id=?').get(workspaceId.toLowerCase());
}
export function demandOf(
  db: SqlConnection,
  suite: SuiteOfRun,
  choice: AgentChoice | null,
  userId: string | null,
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
    personalAllowed: personalAgentsAllowed(db, workspaceId),
  };
}
const storedChoice = (value: unknown): AgentChoice | null =>
  typeof value === 'string' ? (JSON.parse(value) as AgentChoice) : null;

/** A stored run's demand, as of now. */
export function runDemand(db: SqlConnection, runId: string): AgentDemand {
  const row = db
    .prepare(
      `SELECT r.workspace_id,r.suite_id,r.run_on_json,a.principal_id user_id FROM runs r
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
  );
}

/**
 * The choice a new run keeps, refused here when the person may not use the agent they named. An agent that is offline
 * or paused is accepted: the run waits for it and says so.
 */
export function chooseAgent(db: SqlConnection, suite: SuiteOfRun, asked: Run['runOn'] | AgentChoice): Run['runOn'] {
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
  const demand = demandOf(db, suite, { kind: 'agent', agentId }, actingUser());
  if (agent.ownerUserId !== null && agent.ownerUserId !== demand.person) throw new StorageError('agent_not_allowed');
  if (agent.ownerUserId !== null && !demand.personalAllowed) throw new StorageError('personal_agents_off');
  if (!allowsAgent(agent, demand)) throw new StorageError('agent_label_required');
  return { kind: 'agent', agentId, agentName: row.name as string };
}
