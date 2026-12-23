import type { RunHostRecord } from '@beetle/contracts/api';
import type { RunAgent, RunOfWorkspace } from '../../../../ports/agents.js';
import type { RuntimeObservation } from '../../../../ports/runtime.js';
import type { SqlConnection } from '../connection.js';
import { BUNDLED_AGENT_ID } from '../migration064.js';

/** The agent a journal authority belongs to; every journal no remote agent holds is the bundled agent's. */
function agentOf(db: SqlConnection, authority: string): RunAgent | null {
  const agent =
    db.prepare('SELECT id,name,kind FROM agents WHERE journal_authority=?').get(authority) ??
    db.prepare('SELECT id,name,kind FROM agents WHERE id=?').get(BUNDLED_AGENT_ID);
  return agent ? { id: agent.id as string, name: agent.name as string, kind: agent.kind as RunAgent['kind'] } : null;
}
/**
 * What a claim writes into its execution record, copied so that a later rename, revoke or
 * hardware change leaves the run's history as it was. Stored in migration 066's `host_json`.
 */
export function hostSnapshot(db: SqlConnection, authority: string, host: RuntimeObservation['host']): string | null {
  const agent = agentOf(db, authority);
  if (!agent) return null;
  const facts = {
    cpuMillis: null,
    memoryBytes: null,
    architecture: null,
    operatingSystem: null,
    dockerVersion: null,
    ...host,
  };
  const record: RunHostRecord = { id: agent.id, kind: agent.kind, name: agent.name, ...facts };
  return JSON.stringify(record);
}
function execution(db: SqlConnection, input: RunOfWorkspace) {
  return db
    .prepare(
      `SELECT e.journal_authority,e.host_json FROM execution_records e JOIN runs r ON r.id=e.run_id
       AND r.active_attempt_id=e.attempt_id WHERE r.id=? AND r.organization_id=? AND r.workspace_id=?`,
    )
    .get(input.runId, input.organizationId, input.workspaceId);
}
export function runHost(db: SqlConnection, input: RunOfWorkspace): RunHostRecord | null {
  const stored = execution(db, input)?.host_json;
  return typeof stored === 'string' ? (JSON.parse(stored) as RunHostRecord) : null;
}
export function runAgent(db: SqlConnection, input: RunOfWorkspace): RunAgent | null {
  const row = execution(db, input);
  if (!row) return null;
  if (typeof row.host_json !== 'string') return agentOf(db, row.journal_authority as string);
  const { id, name, kind } = JSON.parse(row.host_json) as RunHostRecord;
  return { id, name, kind };
}
