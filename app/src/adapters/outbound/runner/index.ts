import type { RunnerLiveHistoryGateway } from '../../../ports/run-live-history.js';
import type { RunnerSettlementGateway } from '../../../ports/runner-settlement.js';
import type { RunnerRetirementGateway } from '../../../ports/runner-retirement.js';
import type { RunnerExportGateway } from '../../../ports/export-runner.js';
import type { LoadedAgentConfiguration, RunnerInputSource } from '../../../ports/runner.js';
import type { RunnerLiveMetricGateway } from '../../../ports/run-live-metrics.js';
import type { RunnerCapacityPolicyGateway } from '../../../ports/runtime-pool.js';
import type { SecretVault } from '../../../ports/secret-vault.js';
import { openGateway } from './gateway.js';
import { nativeIo } from './native.js';

/** Installation-owned, bounded Node HTTP gateway. Closing retains original I/O. `inputs`: remote agents only. */
export function createRunnerGateway(
  loaded: LoadedAgentConfiguration,
  inputs?: RunnerInputSource,
  secrets?: SecretVault,
): RunnerLiveMetricGateway &
  RunnerLiveHistoryGateway &
  RunnerExportGateway &
  RunnerRetirementGateway &
  RunnerSettlementGateway &
  RunnerCapacityPolicyGateway {
  return openGateway(loaded, nativeIo, inputs, secrets);
}

export { startDeliveryRuntime } from './delivery/index.js';
export { eventDiscovery as createEventDiscovery } from './delivery/event-discovery.js';
export { routedGateway } from './router.js';
export type { AgentRoute, AgentGateway } from './router.js';
