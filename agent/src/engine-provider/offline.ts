import type { RuntimePlan } from '../backends/docker/index.js';
import type { EngineProvider } from './types.js';

/**
 * A plan that does not report (the offline export engine) has no network and reads and writes staged folders, so
 * only the Docker daemon the agent is installed with can run it, whichever provider runs reporting engines. The
 * choice is made from the plan alone, so a restarted agent reaches the same engine the same way.
 */
export function withOfflineProvider(
  chosen: EngineProvider<RuntimePlan>,
  offline: EngineProvider<RuntimePlan>,
): EngineProvider<RuntimePlan> {
  const of = (plan: RuntimePlan): EngineProvider<RuntimePlan> => (plan.reporting ? chosen : offline);
  return {
    name: chosen.name,
    limits: chosen.limits,
    identify: (plan) => of(plan).identify(plan),
    sizeOf: (plan) => of(plan).sizeOf(plan),
    create: (plan, operation) => of(plan).create(plan, operation),
    start: (plan, operation) => of(plan).start(plan, operation),
    status: (plan, operation) => of(plan).status(plan, operation),
    stop: (plan, operation, graceDeadline) => of(plan).stop(plan, operation, graceDeadline),
    kill: (plan, operation) => of(plan).kill(plan, operation),
    reap: (plan, operation, evidence) => of(plan).reap(plan, operation, evidence),
    reapRetired: (plan, operation, binding, associations) =>
      of(plan).reapRetired(plan, operation, binding, associations),
    sampleResources: async (plan, operation) =>
      (await of(plan).sampleResources?.(plan, operation)) ?? {
        cpuMillis: null,
        memoryBytes: null,
        pids: null,
        reason: 'unsupported',
      },
  };
}
