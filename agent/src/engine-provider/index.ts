import { dockerProvider } from '../backends/docker/index.js';
import { ecsProvider, sdkApi } from '../backends/ecs/index.js';
import { httpApi, taskRunnerProvider } from '../backends/task-runner/index.js';
import type { RunnerApi } from '../backends/task-runner/index.js';
import { httpsApi, inClusterAccess, kubeconfigAccess, kubernetesProvider } from '../backends/kubernetes/index.js';
import type { KubeApi } from '../backends/kubernetes/index.js';
import type { EcsApi } from '../backends/ecs/index.js';
import type { DockerTransport, RuntimePlan } from '../backends/docker/index.js';
import { EngineCount, withLimits } from './limits.js';
import { DEFAULT_ENGINE_PROVIDER, resolveLimits } from './settings.js';
import type { EngineProviderSettings } from './settings.js';
import type { EngineProvider, LiveReadReply } from './types.js';

export {
  parseEngineProviderSettings,
  resolveLimits,
  DEFAULT_ENGINE_PROVIDER,
  readsInputsFromStore,
} from './settings.js';
export { engineProviderFromEnvironment, ENGINE_PROVIDER_ENVIRONMENT } from './environment.js';
export { parseEcsSettings } from './ecs-settings.js';
export type { EcsSettings } from './ecs-settings.js';
export { parseKubernetesSettings } from './kubernetes-settings.js';
export type { KubernetesSettings } from './kubernetes-settings.js';
export { parseTaskRunnerSettings } from './task-runner-settings.js';
export type { TaskRunnerSettings } from './task-runner-settings.js';
export type { EngineProviderSettings } from './settings.js';
export { EngineCount, withLimits, fits } from './limits.js';
export { ENGINE_PROVIDERS, failure } from './types.js';
export type {
  CleanupEvidence,
  EngineProvider,
  EngineProviderName,
  EngineStatus,
  LiveReadReply,
  MutationResult,
  Observation,
  Operation,
  ProviderLimits,
  ResourceReading,
  RunSize,
} from './types.js';

export interface EngineProviderOptions {
  readonly settings?: EngineProviderSettings;
  readonly transport: DockerTransport;
  /** Where a reporting engine's pushed live frames are read from; every provider gets it, none reads a mailbox. */
  /** Replaces the AWS SDK client for the `ecs` provider; qualification and tooling only, never a request value. */
  readonly ecsApi?: EcsApi;
  /** Replaces the HTTPS client for the `kubernetes` provider; qualification and tooling only. */
  readonly kubeApi?: KubeApi;
  /** Replaces the HTTP client for the `task-runner` provider; qualification and tooling only. */
  readonly runnerApi?: RunnerApi;
  readonly readLive?: (plan: RuntimePlan) => LiveReadReply;
}
/**
 * Picks the installed provider (default `docker`). One count is shared by every provider the
 * returned factory makes, so the concurrency bound covers the whole installation.
 */
export function engineProviderFactory(options: EngineProviderOptions): () => EngineProvider<RuntimePlan> {
  const settings = options.settings ?? DEFAULT_ENGINE_PROVIDER;
  const limits = resolveLimits(settings);
  const count = new EngineCount();
  switch (settings.provider) {
    case 'docker':
      return () => withLimits(withLive(dockerProvider(options.transport, limits), options.readLive), count);
    case 'ecs': {
      const ecs = settings.ecs!;
      const api = options.ecsApi ?? sdkApi(ecs);
      return () => withLimits(withLive(ecsProvider(api, ecs, limits), options.readLive), count);
    }
    case 'kubernetes': {
      const kubernetes = settings.kubernetes!;
      const api =
        options.kubeApi ??
        httpsApi(kubernetes.kubeconfig ? kubeconfigAccess(kubernetes.kubeconfig) : inClusterAccess());
      return () => withLimits(withLive(kubernetesProvider(api, kubernetes, limits), options.readLive), count);
    }
    case 'task-runner': {
      const taskRunner = settings.taskRunner!;
      const api = options.runnerApi ?? httpApi(taskRunner);
      return () => withLimits(withLive(taskRunnerProvider(api, taskRunner, limits), options.readLive), count);
    }
  }
}

function withLive(
  provider: EngineProvider<RuntimePlan>,
  read: EngineProviderOptions['readLive'],
): EngineProvider<RuntimePlan> {
  if (!read) return provider;
  return { ...provider, readLive: (plan) => Promise.resolve(read(plan)) };
}
