import { holds } from '../../../domain/settings/index.js';
import type { RunSize } from '../../../domain/settings/index.js';
import { storedSize } from './agents/sizes.js';
import { runDemand } from './agents/demand.js';
import { runNeedsStoredSecrets } from './secret-agents.js';
import { allowsAgent } from '../../../domain/runs/agent-choice.js';
import type { AgentDemand, ChoosableAgent } from '../../../domain/runs/agent-choice.js';
import type { ExportConfiguration } from '../../../ports/exports.js';
import type { DispatchBlockReason } from '../../../ports/dispatch.js';
import type { RunConfiguration } from '../../../ports/runs.js';
import type { RuntimeObservation } from '../../../ports/runtime.js';
import type { SqlConnection, SqlRow } from './connection.js';
import type { DispatchFact } from './dispatch-candidates.js';
import { DispatchEligibilityOwner, blocked } from './dispatch-eligibility.js';
import type { Settings } from './settings.js';

/** One agent that may take new runs, with the policy counted against it alone (decision 078). */
interface Candidate extends ChoosableAgent {
  readonly bundled: boolean;
  readonly authority: string | null;
  readonly policy: DispatchEligibilityOwner;
  /** From its latest report, connected or not; null when it never reported. */
  readonly size: RunSize | null;
}
export type Placed =
  | {
      kind: 'ready';
      /** Remote agent's journal authority; null places on the bundled agent. */
      remote: string | null;
      runtime: Readonly<RuntimeObservation>;
      storage: NonNullable<DispatchEligibilityOwner['storage']>;
    }
  | { kind: 'blocked'; reason: DispatchBlockReason };

interface AgentRow {
  readonly id: string;
  readonly kind: string;
  readonly journal_authority: string | null;
  readonly labels_json: string;
  readonly owner_user_id: string | null;
}
function agentRows(db: SqlConnection): AgentRow[] {
  return db
    .prepare(
      `SELECT id,kind,journal_authority,labels_json,owner_user_id,run_cpu_millis,run_memory_bytes FROM agents
       WHERE draining=0 AND revoked_at IS NULL AND (kind='bundled' OR journal_authority IS NOT NULL)
       ORDER BY kind,created_at,id`,
    )
    .all() as unknown as AgentRow[];
}
/** A chosen agent that is no candidate at all: say which of the reasons it is. */
function absent(db: SqlConnection, demand: AgentDemand): DispatchBlockReason {
  if (demand.choice?.kind !== 'agent') return 'no_matching_agent';
  const row = db
    .prepare('SELECT id,labels_json,owner_user_id,draining FROM agents WHERE id=? AND revoked_at IS NULL')
    .get(demand.choice.agentId);
  const usable =
    row &&
    allowsAgent(
      {
        id: row.id as string,
        ownerUserId: (row.owner_user_id as string | null) ?? null,
        labels: JSON.parse(row.labels_json as string) as string[],
      },
      demand,
    );
  if (!usable) return 'chosen_agent_unavailable';
  return Number(row.draining) === 1 ? 'chosen_agent_draining' : 'chosen_agent_offline';
}

/** Chooses the agent for each queued run: connected, not draining, allowed, fitting and least loaded. */
export class Placement {
  private readonly candidates: readonly Candidate[];
  private readonly barriers = new Map<Candidate, number | null>();
  private readonly demands = new Map<string, AgentDemand>();
  private readonly secretRuns = new Map<string, boolean>();
  constructor(
    private readonly db: SqlConnection,
    settings: Settings,
    config: RunConfiguration,
    exports: ExportConfiguration,
  ) {
    this.candidates = agentRows(db).map((row) => {
      const bundled = row.kind === 'bundled';
      const authority = bundled ? null : row.journal_authority;
      const view = authority
        ? {
            runtime: settings.remoteRuntime(authority),
            userPool: false,
            owns: (other: string | null) => other === authority,
          }
        : undefined;
      return {
        id: row.id,
        ownerUserId: row.owner_user_id,
        bundled,
        authority,
        labels: JSON.parse(row.labels_json) as string[],
        policy: new DispatchEligibilityOwner(db, settings, config, exports, view),
        size: storedSize(row as unknown as SqlRow, settings.capacity().installation.values.pool),
      };
    });
  }
  private demand(runId: string): AgentDemand {
    let demand = this.demands.get(runId);
    if (!demand) this.demands.set(runId, (demand = runDemand(this.db, runId)));
    return demand;
  }
  private needsSecrets(runId: string): boolean {
    let needs = this.secretRuns.get(runId);
    if (needs === undefined) this.secretRuns.set(runId, (needs = runNeedsStoredSecrets(this.db, runId)));
    return needs;
  }
  private accepts(candidate: Candidate, row: DispatchFact): boolean {
    return allowsAgent(candidate, this.demand(row.run_id));
  }
  private eligible(row: DispatchFact): Candidate[] {
    return this.candidates
      .filter((candidate) => this.accepts(candidate, row))
      .sort((a, b) => Math.sign(a.policy.load() - b.policy.load()) || Number(b.bundled) - Number(a.bundled));
  }
  private barrier(candidate: Candidate, rows: readonly DispatchFact[]): number | null {
    let value = this.barriers.get(candidate);
    if (value === undefined) {
      value = candidate.policy.barrier(rows, (row) => this.accepts(candidate, row));
      this.barriers.set(candidate, value);
    }
    return value;
  }
  evaluate(row: DispatchFact, rows: readonly DispatchFact[]): Placed {
    const reasons: DispatchBlockReason[] = [];
    for (const candidate of this.eligible(row)) {
      const { policy } = candidate;
      const decision = policy.evaluate(row, this.barrier(candidate, rows));
      if (decision.kind === 'blocked') {
        reasons.push(decision.reason);
        continue;
      }
      const { runtime } = policy.capacity;
      if (runtime === null || policy.storage === null) reasons.push('capacity_unknown');
      else if (!runtime.labSecrets && this.needsSecrets(row.run_id)) reasons.push('secrets_unsupported');
      else return { kind: 'ready', remote: candidate.authority, runtime, storage: policy.storage };
    }
    return blocked(this.explain(row, reasons));
  }
  /** Why the run waits for resources or isolation; null when some agent could take it now. */
  reason(
    row: DispatchFact,
  ): Exclude<DispatchBlockReason, 'isolated_predecessor' | 'not_queued' | 'untracked_intent'> | null {
    const reasons: DispatchBlockReason[] = [];
    for (const { policy } of this.couldHold(row)) {
      const own = policy.individual(row);
      const reason =
        own.kind === 'blocked'
          ? own.reason
          : policy.isolationConflict(row)
            ? 'isolated'
            : (policy.sharingConflict(row) ?? (policy.outputShortfall(row) ? 'output_unavailable' : null));
      if (reason === null) return null;
      reasons.push(reason);
    }
    return this.explain(row, reasons) as ReturnType<Placement['reason']>;
  }
  /** The figures behind `output_unavailable`, from the agent with the most output space free. */
  outputSpace(row: DispatchFact) {
    const short = this.couldHold(row).flatMap(({ policy }) => policy.outputShortfall(row) ?? []);
    return short.sort((a, b) => b.freeBytes - a.freeBytes)[0];
  }
  /** An agent too small for the run says nothing about why it waits for one that is large enough. */
  private couldHold(row: DispatchFact): Candidate[] {
    const eligible = this.eligible(row);
    const need = { cpuMillis: row.cpu_millis, memoryBytes: row.memory_bytes };
    const holding = eligible.filter(({ size }) => size === null || holds(size, need));
    return holding.length > 0 ? holding : eligible;
  }
  /** A fitting reason from a connected agent says more than another agent being offline. */
  private explain(row: DispatchFact, reasons: readonly DispatchBlockReason[]): DispatchBlockReason {
    // An agent whose limits are below the run's says nothing about why it waits for one that allows it.
    const found =
      reasons.find((reason) => reason !== 'capacity_unknown' && reason !== 'per_run_ceiling') ??
      reasons.find((reason) => reason !== 'capacity_unknown') ??
      reasons[0];
    if (found === undefined) return absent(this.db, this.demand(row.run_id));
    return found === 'capacity_unknown' && this.demand(row.run_id).choice?.kind === 'agent'
      ? 'chosen_agent_offline'
      : found;
  }
}
