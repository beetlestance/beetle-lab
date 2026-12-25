import type { LoadedAgentConfiguration, RunnerInputSource } from '../../../ports/runner.js';
import type { SecretVault } from '../../../ports/secret-vault.js';
import { openGateway } from './gateway.js';
import { KeptConnection } from './kept.js';
import { nativeIo } from './native.js';

/** Installation-owned, bounded Node HTTP gateway. Closing retains original I/O. */
export function createRunnerGateway(
  loaded: LoadedAgentConfiguration,
  secrets?: SecretVault,
): ReturnType<typeof openGateway> {
  return openGateway(loaded, nativeIo, undefined, secrets);
}

/** A remote agent's gateway: it sends that agent the run's files, and polls it over one kept connection. */
export function createRemoteGateway(
  loaded: LoadedAgentConfiguration,
  inputs: RunnerInputSource,
  secrets: SecretVault,
): ReturnType<typeof openGateway> {
  return openGateway(loaded, nativeIo, inputs, secrets, new KeptConnection());
}

export { startDeliveryRuntime } from './delivery/index.js';
export { eventDiscovery as createEventDiscovery } from './delivery/event-discovery.js';
export { routedGateway } from './router.js';
export type { AgentRoute, AgentGateway } from './router.js';
