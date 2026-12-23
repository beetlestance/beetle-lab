import type { RunAgent } from '../../../../ports/agents.js';
import type { SqlConnection } from '../connection.js';
import { BUNDLED_AGENT_ID } from '../migration064.js';

/**
 * A revoked agent is never heard again, so no later evidence can contradict this: its unfinished
 * runs end `runtime_lost`. Custody rows stay, execution charge included (only the agent's final
 * admission may release it); every count of held work leaves them out (`charge.ts`).
 */
function closeRuns(db: SqlConnection, authority: string): number {
  const closed = db
    .prepare(
      `UPDATE runs SET state='errored',outcome='inconclusive',reason='runtime_lost',version=version+1
       WHERE state IN ('dispatching','active','finalizing') AND active_attempt_id IN
       (SELECT attempt_id FROM execution_records WHERE journal_authority=?)`,
    )
    .run(authority);
  return Number(closed.changes);
}
export function revokeAgent(db: SqlConnection, id: string, now: string): { closedRuns: number } | null {
  if (id === BUNDLED_AGENT_ID) return null;
  const row = db.prepare('SELECT public_key,journal_authority FROM agents WHERE id=? AND revoked_at IS NULL').get(id);
  if (!row) return null;
  if (row.public_key === null) {
    db.prepare('DELETE FROM agents WHERE id=?').run(id);
    return { closedRuns: 0 };
  }
  db.prepare('UPDATE agents SET revoked_at=?,draining=0 WHERE id=?').run(now, id);
  return { closedRuns: closeRuns(db, row.journal_authority as string) };
}
export function requirement(db: SqlConnection, scopeId: string): string | null {
  const row = db.prepare('SELECT label FROM agent_requirements WHERE scope_id=?').get(scopeId);
  return row ? (row.label as string) : null;
}
export function putRequirement(
  db: SqlConnection,
  input: {
    scopeKind: 'workspace' | 'suite';
    scopeId: string;
    organizationId: string;
    workspaceId: string;
    label: string | null;
  },
): null {
  db.prepare('DELETE FROM agent_requirements WHERE scope_id=?').run(input.scopeId);
  if (input.label !== null)
    db.prepare(
      'INSERT INTO agent_requirements(scope_id,scope_kind,organization_id,workspace_id,label) VALUES(?,?,?,?,?)',
    ).run(input.scopeId, input.scopeKind, input.organizationId, input.workspaceId, input.label);
  return null;
}
export function runAgent(
  db: SqlConnection,
  input: { runId: string; organizationId: string; workspaceId: string },
): RunAgent | null {
  const row = db
    .prepare(
      `SELECT e.journal_authority FROM execution_records e JOIN runs r ON r.id=e.run_id
       AND r.active_attempt_id=e.attempt_id WHERE r.id=? AND r.organization_id=? AND r.workspace_id=?`,
    )
    .get(input.runId, input.organizationId, input.workspaceId);
  if (!row) return null;
  const agent =
    db.prepare('SELECT id,name,kind FROM agents WHERE journal_authority=?').get(row.journal_authority as string) ??
    db.prepare('SELECT id,name,kind FROM agents WHERE id=?').get(BUNDLED_AGENT_ID);
  return agent ? { id: agent.id as string, name: agent.name as string, kind: agent.kind as RunAgent['kind'] } : null;
}
