import { BACKEND_CLEANUP_CONTROL_BYTES } from '../../../ports/cleanup-control.js';
import type { ExecutionResourceFact } from '../../../ports/execution-resources.js';
import type { ExportConfiguration } from '../../../ports/exports.js';
import { chargedExportResources, pendingExportResources } from './export-jobs/resources.js';
import type { SqlConnection } from './connection.js';
import { validateApi } from '@beetle/contracts/api';
import type { DispatchBlockReason, DispatchEligibility } from '../../../ports/dispatch.js';
import { storageFits } from '../../../domain/settings/index.js';
import type { OrganizationCapacity } from '../../../domain/settings/index.js';
import type { RunConfiguration } from '../../../ports/runs.js';
import type { Settings } from './settings.js';
import { executionRegistryDigest } from './execution-intents.js';
import { hasUntrackedOwnership } from './execution-ownership.js';
import { chargedFacts, retainedClaim } from './dispatch-candidates.js';
import type { DispatchFact } from './dispatch-candidates.js';
import { StorageError } from './protocol.js';
import { isOwnMachine } from '../../../application/run-comparison/target-reach.js';
import { REMOTE_AGENT_RUN_LIMIT } from './agents/limits.js';
import { claimableUsage, unfinalizedRuns } from './agents/charge.js';

type Capacity = ReturnType<Settings['capacity']>;
/** Decision 078: the one agent this policy instance places onto. Absent: the bundled agent. */
export interface AgentView {
  readonly runtime: Capacity['runtime'];
  /** Whether a charged delivery bound to this journal authority counts against this agent. */
  owns(authority: string | null): boolean;
  /** False for a remote agent: the installation's pool setting sizes the bundled host only. */
  readonly userPool: boolean;
}
const costs = ['cpu_millis', 'memory_bytes', 'pids', 'output_bytes', 'staging_bytes'] as const;
const budgetNames = {
  cpu_millis: 'cpuMillis',
  memory_bytes: 'memoryBytes',
  pids: 'pids',
  output_bytes: 'outputBytes',
  timeout_ms: 'timeoutMs',
} as const;
type IndividualReason = Exclude<
  DispatchBlockReason,
  | 'isolated'
  | 'isolated_predecessor'
  | 'organization_capacity'
  | 'same_target'
  | 'not_queued'
  | 'untracked_intent'
  | 'ownership_unknown'
  | 'chosen_agent_offline'
  | 'chosen_agent_draining'
  | 'chosen_agent_unavailable'
  | 'secrets_unsupported'
>;
type IndividualEligibility = { kind: 'ready' } | { kind: 'blocked'; reason: IndividualReason };
export function blocked<Reason extends DispatchBlockReason>(reason: Reason): { kind: 'blocked'; reason: Reason } {
  return { kind: 'blocked', reason };
}
function safe(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new StorageError('unavailable');
  return value;
}
/** One service is one scheme, host and port; an unparsable target compares as written. */
export function targetKey(target: string | null | undefined): string | null {
  if (target === null || target === undefined) return null;
  try {
    const url = new URL(target);
    const port = url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '');
    return `${url.protocol}//${url.hostname.toLowerCase()}:${port}`;
  } catch {
    return target.trim().toLowerCase();
  }
}
function checkedCosts(row: ExecutionResourceFact): void {
  for (const key of [...costs, 'timeout_ms'] as const) if (safe(row[key]) === 0) throw new StorageError('unavailable');
  safe(row.output_bytes + 65536 + BACKEND_CLEANUP_CONTROL_BYTES);
  if (!['parallel', 'isolated'].includes(row.mode)) throw new StorageError('unavailable');
}
/** The bundled agent owns every delivery no remote agent's journal is bound to. */
export function bundledView(db: SqlConnection, runtime?: Capacity['runtime']): AgentView {
  const remote = new Set(
    db
      .prepare("SELECT journal_authority FROM agents WHERE kind='remote' AND journal_authority IS NOT NULL")
      .all()
      .map((row) => row.journal_authority as string),
  );
  return {
    runtime: runtime ?? null,
    userPool: true,
    owns: (authority) => authority === null || !remote.has(authority),
  };
}
function seen(capacity: Capacity, view: AgentView | undefined): Capacity {
  return view ? Object.freeze({ installation: capacity.installation, runtime: view.runtime }) : capacity;
}
/** Only a remote agent's places are also taken by what it has not finalized. */
function heldByRemote(db: SqlConnection, view: AgentView | undefined): number {
  return view && !view.userPool ? unfinalizedRuns(db, view.owns) : 0;
}
/** What is charged anywhere, and what of it this agent carries. Exports run on the bundled agent only. */
function chargedBy(db: SqlConnection, runs: readonly DispatchFact[], view: AgentView) {
  const exported = chargedExportResources(db);
  const everywhere: ExecutionResourceFact[] = [...runs, ...exported];
  const agent: ExecutionResourceFact[] = [
    ...runs.filter((row) => view.owns(row.journal_authority)),
    ...(view.userPool ? exported : []),
  ];
  return { everywhere, agent };
}
function summed(rows: readonly ExecutionResourceFact[]): Record<(typeof costs)[number], number> {
  const totals = { cpu_millis: 0, memory_bytes: 0, pids: 0, output_bytes: 0, staging_bytes: 0 };
  for (const row of rows) {
    checkedCosts(row);
    for (const key of costs) totals[key] = safe(totals[key] + row[key]);
  }
  return totals;
}
function storageLimits(values: Capacity['installation']['values'], runtime: Capacity['runtime']) {
  if (runtime === null) return null;
  return {
    allocationBytes: Math.min(values.pool.storageBytes, runtime.ceilings.pool.storageBytes),
    reserveBytes: Math.max(values.pool.freeSpaceReserveBytes, runtime.ceilings.pool.freeSpaceReserveBytes),
  };
}
/** Single policy owner for both advisory discovery and immediate authorization. */
export class DispatchEligibilityOwner {
  readonly capacity: Capacity;
  readonly storage: { allocationBytes: number; reserveBytes: number } | null;
  private readonly usage: number;
  private readonly active: ExecutionResourceFact[];
  private readonly everywhere: ExecutionResourceFact[];
  private readonly userPool: boolean;
  private readonly unfinalized: number;
  private readonly totals: Record<(typeof costs)[number], number>;
  private readonly unknown: boolean;
  private readonly registry: Map<string, string>;
  private readonly exportRegistry: Map<string, string>;
  private readonly organizationCaps = new Map<string, OrganizationCapacity>();
  constructor(
    private readonly db: SqlConnection,
    private readonly settings: Settings,
    config: RunConfiguration,
    exports: ExportConfiguration = { profiles: [], pendingLimit: 4096 },
    view?: AgentView,
  ) {
    this.capacity = seen(settings.capacity(), view);
    this.userPool = view?.userPool ?? true;
    const values = this.capacity.installation.values;
    if (!validateApi('InstallationValues', values).ok) throw new StorageError('unavailable');
    this.storage = storageLimits(values, this.capacity.runtime);
    const usage = db.prepare('SELECT charged_bytes FROM installation_storage_usage WHERE id=1').get()?.charged_bytes;
    if (typeof usage !== 'number') throw new StorageError('unavailable');
    this.usage = safe(claimableUsage(db, usage));
    this.unknown = hasUntrackedOwnership(db);
    this.registry = new Map(config.profiles.map((pin) => [pin.engine.profileId, executionRegistryDigest(pin)]));
    this.exportRegistry = new Map(
      exports.profiles.map((pin) => [pin.sourceProfileId, executionRegistryDigest(pin.profile)]),
    );
    const runs = chargedFacts(db);
    for (const row of runs) retainedClaim(row);
    const charged = chargedBy(db, runs, view ?? bundledView(db, this.capacity.runtime));
    this.everywhere = charged.everywhere;
    this.active = charged.agent;
    if (this.everywhere.length > 64) throw new StorageError('unavailable');
    this.totals = summed(this.active);
    this.unfinalized = heldByRemote(db, view);
  }
  individual(row: ExecutionResourceFact): IndividualEligibility {
    const runtime = this.capacity.runtime;
    if (runtime === null) return blocked('capacity_unknown');
    checkedCosts(row);
    const user = this.capacity.installation.values;
    if (!this.profileAvailable(row)) return blocked('profile_unavailable');
    for (const key of Object.keys(budgetNames) as (keyof typeof budgetNames)[]) {
      const name = budgetNames[key];
      if (row[key] > Math.min(user.perRunCeilings[name], runtime.ceilings.perRun[name]))
        return blocked('per_run_ceiling');
    }
    if (costs.slice(0, 4).some((key) => row[key] > this.pool(key))) return blocked('budget_unavailable');
    if (row.staging_bytes > Math.min(runtime.execution.stagingBytes, runtime.execution.perRunStagingBytes))
      return blocked('staging_unavailable');
    if (
      this.storage === null ||
      !storageFits({
        chargedBytes: this.usage,
        requestedBytes: row.storage_bytes ?? row.output_bytes + 65536 + BACKEND_CLEANUP_CONTROL_BYTES,
        ...this.storage,
      })
    )
      return blocked('storage_unavailable');
    return { kind: 'ready' };
  }
  private profileAvailable(row: ExecutionResourceFact): boolean {
    return (
      (row.purpose === 'standalone_export' ? this.exportRegistry : this.registry).get(row.profile_alias) ===
        row.registry_digest &&
      this.capacity.installation.values.supportedProfiles.includes(row.profile_alias) &&
      this.capacity.runtime!.ceilings.supportedProfiles.includes(row.profile_alias)
    );
  }
  /** What the run reserves and what is free, when the output pool's charged runs leave too little for it. */
  outputShortfall(row: ExecutionResourceFact): { needsBytes: number; freeBytes: number } | null {
    if (this.capacity.runtime === null) return null;
    const freeBytes = Math.max(0, this.pool('output_bytes') - this.totals.output_bytes);
    return row.output_bytes > freeBytes ? { needsBytes: row.output_bytes, freeBytes } : null;
  }
  /** CPU already charged to this agent, as a share of its pool: placement picks the lowest. */
  load(): number {
    return this.capacity.runtime === null ? Number.POSITIVE_INFINITY : this.totals.cpu_millis / this.pool('cpu_millis');
  }
  private pool(key: (typeof costs)[number]): number {
    const runtime = this.capacity.runtime;
    if (runtime === null) throw new StorageError('unavailable');
    if (key === 'staging_bytes') return safe(runtime.execution.stagingBytes);
    const name = budgetNames[key];
    if (!this.userPool) return safe(runtime.ceilings.pool[name]);
    return safe(Math.min(this.capacity.installation.values.pool[name], runtime.ceilings.pool[name]));
  }
  barrier(rows: readonly DispatchFact[], accepts: (row: DispatchFact) => boolean = () => true): number | null {
    let oldest: number | null = null;
    for (const row of rows) if (this.fresh(row) === null && accepts(row)) oldest = this.isolatedOrder(row, oldest);
    if (this.userPool) for (const row of pendingExportResources(this.db)) oldest = this.isolatedOrder(row, oldest);
    return oldest;
  }
  private isolatedOrder(row: ExecutionResourceFact, oldest: number | null): number | null {
    if (row.mode !== 'isolated' || this.individual(row).kind !== 'ready') return oldest;
    return oldest === null || row.queue_order! < oldest ? row.queue_order : oldest;
  }
  fresh(row: DispatchFact): DispatchBlockReason | null {
    if (row.queue_order === null || row.attempt_marker === null) return 'untracked_intent';
    if (!this.queued(row)) return 'not_queued';
    if (row.foundation_owned !== 1 || row.attempt_marker !== row.attempt_id || row.outbox_marker !== row.attempt_id)
      throw new StorageError('unavailable');
    return null;
  }
  private queued(row: DispatchFact): boolean {
    return (
      row.current_attempt === 1 &&
      row.state === 'queued' &&
      row.cancellation_requested === 0 &&
      row.generation === null &&
      row.possible_delivery === 0 &&
      row.record_id === null
    );
  }
  evaluate(row: DispatchFact, predecessor: number | null): DispatchEligibility {
    const reason = this.fresh(row);
    if (reason !== null) return blocked(reason);
    return this.evaluateResources(row, predecessor);
  }
  evaluateResources(row: ExecutionResourceFact, predecessor: number | null): DispatchEligibility {
    if (this.unknown) return blocked('ownership_unknown');
    const individual = this.individual(row);
    if (individual.kind === 'blocked') return individual;
    if (this.isolationConflict(row)) return blocked('isolated');
    if (row.mode === 'parallel' && predecessor !== null && row.queue_order! > predecessor)
      return blocked('isolated_predecessor');
    const sharing = this.sharingConflict(row);
    return sharing === null ? this.remaining(row) : blocked(sharing);
  }
  isolationConflict(row: ExecutionResourceFact): boolean {
    return (
      this.active.some((active) => active.mode === 'isolated') || (row.mode === 'isolated' && this.active.length > 0)
    );
  }
  /**
   * Decision 036: never two charged runs against one service, and one organisation's
   * charged runs stay within its CPU and memory cap.
   */
  sharingConflict(row: ExecutionResourceFact): 'same_target' | 'organization_capacity' | null {
    const target = targetKey(row.target);
    // Two runs against one service skew each other wherever they run. An address of "this machine" is a different
    // service on each agent's machine, so there only this agent's runs count.
    const rivals = target !== null && isOwnMachine(row.target!) ? this.active : this.everywhere;
    if (target !== null && rivals.some((active) => targetKey(active.target) === target)) return 'same_target';
    const organization = row.organization_id;
    if (organization === undefined) return null;
    const cap = this.organizationCap(organization);
    const charged = this.active.filter((active) => active.organization_id === organization);
    const total = (key: 'cpu_millis' | 'memory_bytes') => charged.reduce((sum, active) => sum + active[key], row[key]);
    return total('cpu_millis') > cap.cpuMillis || total('memory_bytes') > cap.memoryBytes
      ? 'organization_capacity'
      : null;
  }
  private organizationCap(organizationId: string): OrganizationCapacity {
    let cap = this.organizationCaps.get(organizationId);
    if (cap === undefined) {
      cap = this.settings.organizationCapacity(organizationId);
      this.organizationCaps.set(organizationId, cap);
    }
    return cap;
  }
  private remaining(row: ExecutionResourceFact): DispatchEligibility {
    const runtime = this.capacity.runtime;
    if (runtime === null) return blocked('capacity_unknown');
    const own = this.userPool ? this.capacity.installation.values.pool.concurrency : REMOTE_AGENT_RUN_LIMIT;
    const concurrency = Math.min(own, runtime.ceilings.pool.concurrency);
    // A remote agent's runs that are released but not finalized still take its places.
    const held = this.userPool ? this.active.length : Math.max(this.active.length, this.unfinalized);
    if (held >= Math.min(64, safe(concurrency)) || this.everywhere.length >= 64) return blocked('budget_unavailable');
    for (const key of costs) {
      if (row[key] > this.pool(key) - this.totals[key])
        return blocked(key === 'staging_bytes' ? 'staging_unavailable' : 'budget_unavailable');
    }
    return { kind: 'ready' };
  }
}
