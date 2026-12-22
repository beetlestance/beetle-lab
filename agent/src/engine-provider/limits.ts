import type {
  EngineProvider,
  EngineStatus,
  MutationResult,
  Observation,
  Operation,
  ProviderLimits,
  RunSize,
} from './types.js';

/** Engines the installation holds at once, shared by every provider instance the agent makes. */
export class EngineCount {
  private readonly held = new Set<string>();
  /** True when the engine is already counted or a slot was free; counts it either way it succeeds. */
  acquire(key: string, maximum: number): boolean {
    if (this.held.has(key)) return true;
    if (this.held.size >= maximum) return false;
    this.held.add(key);
    return true;
  }
  has(key: string): boolean {
    return this.held.has(key);
  }
  release(key: string): void {
    this.held.delete(key);
  }
  get size(): number {
    return this.held.size;
  }
}

export function fits(size: RunSize | undefined, largest: RunSize): boolean {
  return (
    size !== undefined &&
    size.cpuMillis <= largest.cpuMillis &&
    size.memoryBytes <= largest.memoryBytes &&
    size.pids <= largest.pids
  );
}
const refused = (reason: 'rejected' | 'overflow'): MutationResult<never> => ({ outcome: 'rejected', reason });
const gone = (status: Observation): boolean => status.state === 'missing' || status.state === 'exited';
const stopped = (result: MutationResult<EngineStatus>): boolean => result.outcome === 'known';

/**
 * Checks the installed bounds before an engine is created or started, then counts it until it is
 * stopped, gone or reaped. Everything else passes through to the provider untouched.
 */
export function withLimits<Plan>(
  provider: EngineProvider<Plan>,
  count: EngineCount,
  limits: ProviderLimits = provider.limits,
): EngineProvider<Plan> {
  const admit = (plan: Plan): MutationResult<never> | undefined => {
    if (!fits(provider.sizeOf(plan), limits.maxRunSize)) return refused('rejected');
    const key = provider.identify(plan);
    return count.acquire(key, limits.maxConcurrentEngines) ? undefined : refused('overflow');
  };
  const guarded =
    (call: (plan: Plan, operation: Operation) => Promise<MutationResult<EngineStatus>>) =>
    async (plan: Plan, operation: Operation): Promise<MutationResult<EngineStatus>> => {
      const key = provider.identify(plan);
      const held = count.has(key);
      const denied = admit(plan);
      if (denied) return denied;
      const result = await call(plan, operation);
      if (result.outcome === 'rejected' && !held) count.release(key);
      return result;
    };
  const releasing =
    <T>(call: (plan: Plan, operation: Operation) => Promise<MutationResult<T>>) =>
    async (plan: Plan, operation: Operation): Promise<MutationResult<T>> => {
      const result = await call(plan, operation);
      if (result.outcome === 'known') count.release(provider.identify(plan));
      return result;
    };
  return {
    ...provider,
    limits,
    create: guarded((plan, operation) => provider.create(plan, operation)),
    start: guarded((plan, operation) => provider.start(plan, operation)),
    status: async (plan, operation) => {
      const status = await provider.status(plan, operation);
      if (gone(status)) count.release(provider.identify(plan));
      return status;
    },
    stop: async (plan, operation, graceDeadline) => {
      const result = await provider.stop(plan, operation, graceDeadline);
      if (stopped(result)) count.release(provider.identify(plan));
      return result;
    },
    kill: releasing((plan, operation) => provider.kill(plan, operation)),
    reap: (plan, operation, evidence) =>
      releasing((p: Plan, o: Operation) => provider.reap(p, o, evidence))(plan, operation),
    reapRetired: (plan, operation, binding, associations) =>
      releasing((p: Plan, o: Operation) => provider.reapRetired(p, o, binding, associations))(plan, operation),
  };
}
