import { dirname, isAbsolute, join, normalize } from 'node:path';
import { encodeJson } from '@beetle/contracts';
import { immutableSnapshot, requireRule } from '../domain/namespaces/index.js';
import type { LoadedAgentConfiguration } from '../ports/runner.js';
import type { CapacitySource } from '../ports/runtime.js';
import { createRunnerGateway, routedGateway } from '../adapters/outbound/runner/index.js';
import type { AgentRoute } from '../adapters/outbound/runner/index.js';
import { openCapacitySource } from '../adapters/outbound/capacity/index.js';
import type { Metadata, MetadataOptions } from '../adapters/outbound/sqlite/index.js';
import { openAgentOwners } from './agent-owners.js';
import type { OutputRuntimeOptions } from '../ports/output-runtime.js';
import { openOutputRuntime } from './output-runtime/index.js';
import type { ExternalOutputStore } from './output-runtime/index.js';
import { captureDeliveryMetadata, captureOutputMetadata, captureGateway } from './output-parent/capture.js';
import type { AgentRuntime } from './agent-owners.js';
import { AgentStatusBoard } from '../application/installation-status/index.js';
import type { SetAsideClearanceFeed } from '../ports/runs.js';
import type { RuntimePoolAgent } from '../ports/runtime-pool.js';
import type { SecretVault } from '../ports/secret-vault.js';
export type { AgentRuntime } from './agent-owners.js';

export interface AgentRuntimeOptions {
  /** Decision 088: what an agent is sent of a run's stored secrets. */
  readonly secrets?: SecretVault;
  readonly connection: LoadedAgentConfiguration;
  readonly dataRoot: string;
}
/** Copy private values before any foreign await; storage and observation root agree. */
export function captureAgentRuntime(
  options: AgentRuntimeOptions,
  metadata: MetadataOptions,
  inputsDirectory?: string,
): AgentRuntimeOptions {
  const copy = JSON.parse(encodeJson(options, 131072)) as AgentRuntimeOptions;
  requireRule(
    copy !== null && !Array.isArray(copy) && Object.keys(copy).every((key) => ['connection', 'dataRoot'].includes(key)),
  );
  requireRule(
    copy.connection !== null &&
      typeof copy.connection === 'object' &&
      !Array.isArray(copy.connection) &&
      Object.keys(copy.connection).every((key) => ['configuration', 'token'].includes(key)),
  );
  requireRule(typeof copy.connection?.configuration?.expectedInstallationId === 'string');
  requireRule(copy.connection.configuration.expectedInstallationId === metadata.installation.id);
  checkStoragePaths(copy.dataRoot, metadata.path, inputsDirectory);
  return immutableSnapshot(copy);
}
function checkStoragePaths(root: string, metadataPath: string, inputsDirectory?: string): void {
  requireRule(typeof root === 'string' && isAbsolute(root) && normalize(root) === root);
  requireRule(dirname(metadataPath) === root);
  requireRule(inputsDirectory === undefined || inputsDirectory === join(root, 'inputs'));
}
export function agentMetadata(metadata: MetadataOptions, agent: AgentRuntimeOptions | undefined): MetadataOptions {
  if (!agent) return metadata;
  return {
    ...metadata,
    runtime: null,
    runs: { profiles: agent.connection.configuration.profiles, pendingLimit: metadata.runs?.pendingLimit ?? 256 },
    exports: {
      profiles: agent.connection.configuration.exportProfiles ?? [],
      pendingLimit: metadata.exports?.pendingLimit ?? metadata.runs?.pendingLimit ?? 256,
    },
  };
}
/** Every output-deletion lane shares the deletion metadata and the runner gateway. */
function deletionLanes(
  metadata: Metadata,
  gateway: ReturnType<typeof createRunnerGateway>,
): Pick<OutputRuntimeOptions, 'deletions' | 'settlement' | 'retirement' | 'reclaim' | 'copyRelease'> {
  const deletions = metadata.outputDeletions;
  return {
    deletions,
    settlement: { metadata: deletions, store: metadata.outputSettlements, gateway },
    retirement: { metadata: deletions, gateway },
    reclaim: { metadata: deletions },
    copyRelease: { metadata: deletions, gateway },
  };
}
/** The chart worker's queue, and the recorder of interim histories, which reads the agent's frame (decision 076). */
function backgroundOptions(metadata: Metadata, gateway: ReturnType<typeof createRunnerGateway>) {
  return {
    chartJobs: metadata.chartJobs,
    liveHistory: { store: metadata.liveHistory, liveMetrics: gateway.liveMetrics.bind(gateway) },
  };
}
/** Live pool requests stay on the bundled agent, bound to the journal it last showed. */
function bundledPool(board: AgentStatusBoard, gateway: ReturnType<typeof createRunnerGateway>): RuntimePoolAgent {
  return Object.freeze<RuntimePoolAgent>({
    adopted: () => board.snapshot().lastFacts?.capacityPolicy?.adopted,
    request: async (change, signal) => {
      const authority = board.snapshot().lastFacts?.journalAuthority;
      if (authority === undefined) return { ok: false, error: { kind: 'unavailable' } };
      return gateway.capacityPolicy(authority, change, signal);
    },
  });
}
/** Capacity and delivery share one installation-owned gateway and its credits. `outputStore` is
 * the bound external artefact store (decision 044); absent, outputs stay in local files. */
export async function openAgentRuntime(
  options: AgentRuntimeOptions,
  metadata: Metadata,
  outputStore?: ExternalOutputStore,
  setAsideClearances?: SetAsideClearanceFeed,
  remote?: AgentRoute,
): Promise<AgentRuntime> {
  const dataRoot = options.dataRoot;
  const configuration = options.connection.configuration;
  const outputMetadata = captureOutputMetadata(metadata);
  const deliveryMetadata = captureDeliveryMetadata(metadata);
  const freeSpaceReserveBytes = configuration.freeSpaceReserveBytes;
  const local = createRunnerGateway(options.connection, undefined, options.secrets);
  // Decision 078: everything about a run goes to the agent whose journal holds it.
  const gateway = remote ? routedGateway(local, remote) : local;
  if (typeof gateway.output !== 'function' || typeof gateway.attempt !== 'function')
    throw new Error('Missing output gateway capability');
  const capturedGateway = captureGateway(gateway);
  const attempt = gateway.attempt.bind(gateway);
  const outputGateway: OutputRuntimeOptions['gateway'] = Object.freeze({
    output: gateway.output.bind(gateway),
    attempt: (identity) => {
      const client = attempt(identity);
      if (typeof client?.snapshot !== 'function') throw new Error('Missing output snapshot capability');
      return Object.freeze({ snapshot: client.snapshot.bind(client) });
    },
  });
  const board = new AgentStatusBoard(
    configuration.profiles.map((profile) => ({
      profileId: profile.engine.profileId,
      imageDigest: profile.engine.imageDigest,
      id: profile.engine.id,
      configVersion: profile.engine.configVersion,
    })),
  );
  let source: CapacitySource;
  try {
    source = await openCapacitySource({ dataRoot, configuration, gateway, status: board });
  } catch (error) {
    try {
      await capturedGateway.close();
    } catch (closeError) {
      throw new AggregateError([error, closeError], 'Agent runtime startup failed', { cause: closeError });
    }
    throw error;
  }
  const runtime = await openAgentOwners({
    liveMetrics: gateway.liveMetrics.bind(gateway),
    liveHistory: gateway.liveHistory.bind(gateway),
    source,
    gateway: capturedGateway,
    metadata: deliveryMetadata,
    openOutputs: async (onFailure) => {
      const outputs = await openOutputRuntime(
        {
          dataRoot,
          ...outputMetadata,
          gateway: outputGateway,
          ...backgroundOptions(metadata, gateway),
          freeSpaceReserveBytes,
          onFailure,
          exports: { executions: metadata.exportExecutions, outputs: metadata.exportOutputs, gateway },
          ...deletionLanes(metadata, gateway),
          ...(setAsideClearances ? { setAsideClearances } : {}),
        },
        outputStore,
      );
      if (typeof outputs.publishedBytes?.read !== 'function') {
        await outputs.close();
        throw new Error('Missing published output read capability');
      }
      return outputs;
    },
  });
  return Object.freeze({ ...runtime, agentStatus: () => board.snapshot(), runtimePool: bundledPool(board, gateway) });
}
