import { dockerProvider } from '../backends/docker/index.js';
import type { DockerTransport, RuntimePlan } from '../backends/docker/index.js';
import { EngineCount, withLimits } from './limits.js';
import { DEFAULT_ENGINE_PROVIDER, resolveLimits } from './settings.js';
import type { EngineProviderSettings } from './settings.js';
import type { EngineProvider, LiveReadReply } from './types.js';

export { parseEngineProviderSettings, resolveLimits, DEFAULT_ENGINE_PROVIDER } from './settings.js';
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
  }
}

function withLive(
  provider: EngineProvider<RuntimePlan>,
  read: EngineProviderOptions['readLive'],
): EngineProvider<RuntimePlan> {
  if (!read) return provider;
  return { ...provider, readLive: (plan) => Promise.resolve(read(plan)) };
}
