import type { ObservedRuntimeAssociation, RuntimeAssociation } from '../runtime-association/index.js';

/** Provider-neutral failure vocabulary shared by every engine provider. */
export type FailureReason =
  | 'invalid_input'
  | 'unsupported'
  | 'conflict'
  | 'unavailable'
  | 'deadline'
  | 'aborted'
  | 'request_limit'
  | 'response_limit'
  | 'malformed'
  | 'overflow'
  | 'start_fenced'
  | 'unsafe_state'
  | 'cleanup_guard'
  | 'rejected';
export interface Failure {
  readonly ok: false;
  readonly reason: FailureReason;
}
export type Result<T> = { readonly ok: true; readonly value: T } | Failure;
export const failure = (reason: FailureReason): Failure => ({ ok: false, reason });

export interface Operation {
  readonly deadline: number;
  readonly signal?: AbortSignal;
}
/** Proof the caller sealed and acknowledged the engine's output before it is reaped. */
export interface CleanupEvidence {
  readonly sealed: true;
  readonly applicationAcknowledged: true;
}
export interface EngineStatus {
  readonly id: string;
  readonly state: 'created' | 'running' | 'exited' | 'restarting' | 'unknown';
  readonly exitCode: number | null;
  readonly oomKilled: boolean;
}
export type Observation =
  EngineStatus | { readonly state: 'missing' } | { readonly state: 'unknown'; readonly reason: FailureReason };
export type MutationResult<T> =
  | { readonly outcome: 'known'; readonly value: T }
  | { readonly outcome: 'unknown'; readonly reason: FailureReason }
  | { readonly outcome: 'rejected'; readonly reason: FailureReason };
/** Raw engine values; null means unavailable, never measured zero. */
export interface ResourceReading {
  readonly cpuMillis: number | null;
  readonly memoryBytes: number | null;
  readonly pids: number | null;
  readonly reason: null | 'unavailable' | 'unsupported' | 'invalid' | 'counter_reset';
}
export type LiveReadReply =
  | { readonly ok: true; readonly status: number; readonly image: Uint8Array | null; readonly loadEnded?: true }
  | (Failure & { readonly dispatched: boolean });
/** Trusted retirement composition derives this from the exact released Journal original. */
export interface RetiredRuntimeBinding {
  readonly runtimeId: string;
  readonly daemonId: string;
}

/** Durable record of the engine's association with its attempt, kept while it is retired. */
export interface RuntimeAssociationPersistence {
  read(): Promise<RuntimeAssociation | null>;
  commit(observed: ObservedRuntimeAssociation): Promise<RuntimeAssociation>;
}

/** The size of one engine: the three controls every provider can bound. */
export interface RunSize {
  readonly cpuMillis: number;
  readonly memoryBytes: number;
  readonly pids: number;
}
/** Installed bounds, checked before `start`: the largest run and the most engines at once. */
export interface ProviderLimits {
  readonly maxRunSize: RunSize;
  readonly maxConcurrentEngines: number;
}
export type EngineProviderName = 'docker' | 'ecs' | 'kubernetes' | 'task-runner';
export const ENGINE_PROVIDERS: readonly EngineProviderName[] = ['docker', 'ecs', 'kubernetes', 'task-runner'];

/**
 * The one port through which the agent gets, watches, stops and removes an engine. `Plan` is the
 * provider's own opaque description of one run; the port never looks inside it. The Supervisor
 * calls `create` then `start` as two durable steps (decision 061), so they stay separate.
 */
export interface EngineProvider<Plan> {
  readonly name: EngineProviderName;
  readonly limits: ProviderLimits;
  /** Stable per-run identity, used to count engines against `maxConcurrentEngines`. */
  identify(plan: Plan): string;
  /** The size this run asks for, read from the plan; undefined when it cannot be read. */
  sizeOf(plan: Plan): RunSize | undefined;
  /** Makes the engine without running it; never starts. */
  create(plan: Plan, operation: Operation): Promise<MutationResult<EngineStatus>>;
  /** Starts a created engine at most once. */
  start(plan: Plan, operation: Operation): Promise<MutationResult<EngineStatus>>;
  status(plan: Plan, operation: Operation): Promise<Observation>;
  stop(plan: Plan, operation: Operation, graceDeadline: number): Promise<MutationResult<EngineStatus>>;
  kill(plan: Plan, operation: Operation): Promise<MutationResult<EngineStatus>>;
  /** Removes a stopped engine once its output is sealed and acknowledged. */
  reap(plan: Plan, operation: Operation, evidence: CleanupEvidence): Promise<MutationResult<'removed'>>;
  /** Removes an engine found by recorded identity during retirement (decision 039). */
  reapRetired(
    plan: Plan,
    operation: Operation,
    binding: RetiredRuntimeBinding,
    associations?: RuntimeAssociationPersistence,
  ): Promise<MutationResult<'removed'>>;
  sampleResources?(plan: Plan, operation: Operation): Promise<ResourceReading>;
  readLive?(plan: Plan, operation: Operation): Promise<LiveReadReply>;
}
