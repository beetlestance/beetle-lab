import { createK6ConfigSchema } from '@beetle/contracts/engine-config/k6';
import type { ProvisionRequest } from '../types.js';
import { digest } from '../src/capture.js';
import { machineShare, SHARE_STEP } from '../capacity/share.js';
import type { DaemonTotals } from '../capacity/share.js';
import { DEFAULT_RUN_TIMEOUT_MS, LONG_RUN } from './long-runs.js';

const MiB = 1_048_576;
const reserve = { cpuMillis: 250, memoryBytes: 128 * MiB, pids: 16, outputBytes: 0, stagingBytes: 0 };
const controlReserve = { cpuMillis: 3100, memoryBytes: 832 * MiB, pids: 192, outputBytes: 0, stagingBytes: 0 };
const starterShare = { cpuMillis: 2000, memoryBytes: 1024 * MiB };
/**
 * What one run reserves by default. Measured on local Docker, a k6 run peaked at 43 PIDs and wrote
 * about 1 MiB in 3 minutes (5.7 KiB/s, about 1.7 MiB in 5 minutes), so these leave
 * headroom and the pool fits several runs. The per-run ceilings below are higher, for long runs.
 */
const runReservation = { pids: 64, outputBytes: 16 * MiB, timeoutMs: DEFAULT_RUN_TIMEOUT_MS };

/**
 * Shipped editable policy. With measured Docker totals (decision 036) the CPU and memory
 * pool and per-run ceilings become the machine share. The shipped share applies only
 * when Docker was not measured: a larger pool than the agent's limit (capacity less
 * control reserve and headroom) would leave settings refused as capacity_unavailable.
 */
export function starterPolicy(
  daemon?: DaemonTotals,
): Pick<ProvisionRequest, 'installationValues' | 'agentPolicy' | 'engine'> {
  const measured = daemon ? machineShare(daemon, { controlReserve, headroom: reserve }) : null;
  const share = measured ? { ...measured } : { ...starterShare };
  // On a small host (below about 3.35 CPUs or 1.2 GiB) the share is under the shipped default;
  // the default then becomes the share, so settings still validate against the ceilings.
  const ceiling = {
    cpuMillis: Math.min(1000, share.cpuMillis),
    memoryBytes: Math.min(512 * MiB, share.memoryBytes),
    ...{ pids: 128, timeoutMs: LONG_RUN.timeoutMs, outputBytes: LONG_RUN.runOutputBytes },
  };
  const budget = { ...ceiling, ...runReservation };
  const ceilings = measured ? { ...ceiling, ...share } : { ...ceiling };
  return {
    installationValues: {
      pool: {
        ...share,
        pids: 512,
        outputBytes: 256 * MiB,
        concurrency: 64,
        storageBytes: 2048 * MiB,
        freeSpaceReserveBytes: 256 * MiB,
      },
      perRunCeilings: ceilings,
      supportedProfiles: ['k6-local'],
      runDefaults: { engineProfile: 'k6-local', budget: { ...budget } },
      retention: { mode: 'manual' },
    },
    agentPolicy: {
      pool: { ...share, pids: 512, outputBytes: 256 * MiB, stagingBytes: 128 * MiB },
      perRun: {
        cpuMillis: ceilings.cpuMillis,
        memoryBytes: ceilings.memoryBytes,
        pids: 128,
        outputBytes: LONG_RUN.runOutputBytes,
        stagingBytes: 64 * MiB,
      },
      controlReserve: { ...controlReserve },
      headroom: { ...reserve },
      maxConcurrent: 64, // no count limit of its own; the resource queues decide (decision 063)
      maxTimeoutMs: LONG_RUN.timeoutMs,
      observationTtlMs: 1000,
      requiredSensors: [],
    },
    engine: {
      manifestId: 'k6-v1',
      profileId: 'k6-local',
      catalogVersion: 1,
      configVersion: 1,
      tmpfsBytes: 16 * MiB,
      manifest: {
        protocolVersion: '1.0',
        engineId: 'k6',
        engineVersion: '2.4.0',
        imageDigest: 'sha256:' + '0'.repeat(64),
        protocolRange: { minimum: '1.0', maximum: '1.0' },
        schemas: {
          config: createK6ConfigSchema(digest).schemaId,
          result: 'https://beetle-lab.dev/contracts/runner/v1/engine-result',
        },
        capabilities: ['http'],
        supportedControls: ['cpu', 'memory', 'pids', 'timeout', 'output'],
        defaultBudget: { ...budget },
        // An existing installation's request must reproduce its recorded minimum; `--share auto` lowers it.
        minimumBudget: { ...budget, ...(measured ? SHARE_STEP : {}), timeoutMs: 1, outputBytes: 1 },
        backends: ['docker'],
        network: { required: true, profile: 'target-egress' },
        phases: (['validate', 'prepare', 'execute', 'collect', 'seal'] as const).map((phase) => ({
          phase,
          timeoutMs: phase === 'execute' || phase === 'prepare' ? budget.timeoutMs : 5000,
          workUnits: 100,
          // An engine lets execute follow the run's own time and output; only engines before that read these.
          outputBytes: phase === 'execute' ? budget.outputBytes : 4 * MiB,
        })),
        entrypoint: { executable: 'node', arguments: ['/beetle/bootstrap/main.js'] },
      },
    },
  };
}
