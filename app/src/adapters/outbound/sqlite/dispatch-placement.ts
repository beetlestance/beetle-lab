import type { ExportConfiguration } from '../../../ports/exports.js';
import type { DispatchBlockReason } from '../../../ports/dispatch.js';
import type { RunConfiguration } from '../../../ports/runs.js';
import type { RuntimeObservation } from '../../../ports/runtime.js';
import type { SqlConnection } from './connection.js';
import type { DispatchFact } from './dispatch-candidates.js';
import { DispatchEligibilityOwner, blocked, bundledView } from './dispatch-eligibility.js';
import type { Settings } from './settings.js';

/** One agent that may take new runs, with the policy counted against it alone (decision 078). */
interface Candidate {
  readonly bundled: boolean;
  readonly authority: string | null;
  readonly labels: readonly string[];
  readonly policy: DispatchEligibilityOwner;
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
  readonly kind: string;
  readonly journal_authority: string | null;
  readonly labels_json: string;
}
function agentRows(db: SqlConnection): AgentRow[] {
  return db
    .prepare(
      `SELECT kind,journal_authority,labels_json FROM agents WHERE draining=0 AND revoked_at IS NULL
       AND (kind='bundled' OR journal_authority IS NOT NULL) ORDER BY kind,created_at,id`,
    )
    .all() as unknown as AgentRow[];
}

/** Chooses the agent for each queued run: connected, not draining, labelled, fitting and least loaded. */
export class Placement {
  private readonly candidates: readonly Candidate[];
  private readonly barriers = new Map<Candidate, number | null>();
  private readonly labelled: boolean;
  constructor(
    private readonly db: SqlConnection,
    settings: Settings,
    config: RunConfiguration,
    exports: ExportConfiguration,
  ) {
    const bound = bundledView(db);
    this.candidates = agentRows(db).map((row) => {
      const bundled = row.kind === 'bundled';
      const authority = bundled ? null : row.journal_authority;
      const view = authority
        ? {
            runtime: settings.remoteRuntime(authority),
            userPool: false,
            owns: (other: string | null) => other === authority,
            live: bound.live,
          }
        : undefined;
      return {
        bundled,
        authority,
        labels: JSON.parse(row.labels_json) as string[],
        policy: new DispatchEligibilityOwner(db, settings, config, exports, view),
      };
    });
    this.labelled = db.prepare('SELECT 1 FROM agent_requirements LIMIT 1').get() !== undefined;
  }
  /** The suite's required label, else the workspace's. */
  private required(runId: string): string | null {
    if (!this.labelled) return null;
    const row = this.db
      .prepare(
        `SELECT COALESCE((SELECT label FROM agent_requirements WHERE scope_id=r.suite_id),
         (SELECT label FROM agent_requirements WHERE scope_id=r.workspace_id)) label FROM runs r WHERE r.id=?`,
      )
      .get(runId);
    return (row?.label as string | null | undefined) ?? null;
  }
  private accepts(candidate: Candidate, row: DispatchFact): boolean {
    const label = this.required(row.run_id);
    return label === null || candidate.labels.includes(label);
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
      else return { kind: 'ready', remote: candidate.authority, runtime, storage: policy.storage };
    }
    return blocked(this.explain(reasons));
  }
  /** Why the run waits for resources or isolation; null when some agent could take it now. */
  reason(
    row: DispatchFact,
  ): Exclude<DispatchBlockReason, 'isolated_predecessor' | 'not_queued' | 'untracked_intent'> | null {
    const reasons: DispatchBlockReason[] = [];
    for (const { policy } of this.eligible(row)) {
      const own = policy.individual(row);
      const reason =
        own.kind === 'blocked' ? own.reason : policy.isolationConflict(row) ? 'isolated' : policy.sharingConflict(row);
      if (reason === null) return null;
      reasons.push(reason);
    }
    return this.explain(reasons) as ReturnType<Placement['reason']>;
  }
  /** A fitting reason from a connected agent says more than another agent being offline. */
  private explain(reasons: readonly DispatchBlockReason[]): DispatchBlockReason {
    return reasons.find((reason) => reason !== 'capacity_unknown') ?? reasons[0] ?? 'no_matching_agent';
  }
}
