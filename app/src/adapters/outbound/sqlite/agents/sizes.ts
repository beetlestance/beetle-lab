import type { Run } from '@beetle/contracts/api';
import { closestAgent, holds } from '../../../../domain/settings/index.js';
import type { AgentSizes, RunSize } from '../../../../domain/settings/index.js';
import type { RunQueueFacts } from '../../../../ports/installation-status.js';
import type { RuntimeObservation } from '../../../../ports/runtime.js';
import type { SqlConnection, SqlRow } from '../connection.js';
import { allowsAgent } from '../../../../domain/runs/agent-choice.js';
import type { AgentDemand } from '../../../../domain/runs/agent-choice.js';
import { runDemand } from './demand.js';

/** Keeps what one run can hold on the reporting agent; no journal authority means the bundled one. */
export function recordAgentSize(db: SqlConnection, { ceilings }: RuntimeObservation, authority?: string): void {
  const cpu = Math.min(ceilings.pool.cpuMillis, ceilings.perRun.cpuMillis);
  const memory = Math.min(ceilings.pool.memoryBytes, ceilings.perRun.memoryBytes);
  db.prepare(
    `UPDATE agents SET run_cpu_millis=?,run_memory_bytes=?
     WHERE ${authority === undefined ? "kind='bundled'" : 'journal_authority=?'}
     AND (run_cpu_millis IS NULL OR run_memory_bytes IS NULL OR run_cpu_millis<>? OR run_memory_bytes<>?)`,
  ).run(cpu, memory, ...(authority === undefined ? [] : [authority]), cpu, memory);
}

/** A stored size as one run could use it: the installation's pool also sizes the bundled agent. */
export function storedSize(row: SqlRow, pool: RunSize): RunSize | null {
  if (row.run_cpu_millis === null || row.run_memory_bytes === null) return null;
  const size = { cpuMillis: Number(row.run_cpu_millis), memoryBytes: Number(row.run_memory_bytes) };
  if (row.kind !== 'bundled') return size;
  return {
    cpuMillis: Math.min(size.cpuMillis, pool.cpuMillis),
    memoryBytes: Math.min(size.memoryBytes, pool.memoryBytes),
  };
}

/** The known sizes of the agents this run may use. */
export function agentSizes(db: SqlConnection, demand: AgentDemand, pool: RunSize): AgentSizes {
  const agents = db
    .prepare(
      `SELECT id,kind,labels_json,owner_user_id,draining,run_cpu_millis,run_memory_bytes FROM agents
       WHERE revoked_at IS NULL ORDER BY kind,created_at,id`,
    )
    .all()
    .flatMap((row) => {
      const size = storedSize(row, pool);
      const agent = {
        id: row.id as string,
        ownerUserId: (row.owner_user_id as string | null) ?? null,
        labels: JSON.parse(row.labels_json as string) as string[],
      };
      return size && allowsAgent(agent, demand) ? [{ size, draining: Number(row.draining) === 1 }] : [];
    });
  return {
    all: agents.map((agent) => agent.size),
    taking: agents.filter((agent) => !agent.draining).map((agent) => agent.size),
  };
}

/** For a queued run that no agent now taking runs can hold: what it needs and the largest has. */
export function outsizedRun(db: SqlConnection, run: Run, pool: RunSize): RunQueueFacts['agentSize'] | null {
  const { taking } = agentSizes(db, runDemand(db, run.id), pool);
  const needs = { cpuMillis: run.budget.cpuMillis, memoryBytes: run.budget.memoryBytes };
  if (taking.length === 0 || taking.some((agent) => holds(agent, needs))) return null;
  return { needs, largest: closestAgent(needs, taking)! };
}
