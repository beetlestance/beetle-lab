import { DockerBackend } from './backend.js';
import { isRuntimePlan } from './prepare.js';
import type { RuntimePlan } from './prepare.js';
import type { DockerTransport } from './types.js';
import type { EngineProvider, ProviderLimits, RunSize } from '../../engine-provider/types.js';

function runSize(plan: RuntimePlan): RunSize | undefined {
  if (!isRuntimePlan(plan)) return undefined;
  const host = plan.spec.HostConfig;
  return { cpuMillis: Math.ceil(host.NanoCpus / 1_000_000), memoryBytes: host.Memory, pids: host.PidsLimit };
}

/** The `docker` provider: today's Docker backend behind the engine provider port, unchanged. */
export function dockerProvider(transport: DockerTransport, limits: ProviderLimits): EngineProvider<RuntimePlan> {
  const backend = new DockerBackend(transport);
  return {
    name: 'docker',
    limits,
    identify: (plan) => plan.name,
    sizeOf: runSize,
    create: (plan, operation) => backend.ensureCreated(plan, operation),
    start: (plan, operation) => backend.dispatchStartOnce(plan, operation),
    status: (plan, operation) => backend.inspect(plan, operation),
    stop: (plan, operation, graceDeadline) => backend.stop(plan, operation, graceDeadline),
    kill: (plan, operation) => backend.kill(plan, operation),
    reap: (plan, operation, evidence) => backend.remove(plan, operation, evidence),
    reapRetired: (plan, operation, binding, associations) =>
      backend.removeRetired(plan, operation, binding, associations),
    sampleResources: (plan, operation) => backend.sampleResources(plan, operation),
    readLive: (plan, operation) => backend.readMailbox(plan, operation),
  };
}
