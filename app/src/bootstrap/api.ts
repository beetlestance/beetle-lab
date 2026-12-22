import { createRunLiveHistoryService } from '../application/run-live-history/index.js';
import { registerRunLiveHistoryRoutes } from '../adapters/inbound/http/run-live-history/index.js';
import { combinedStall, readinessRefusal, registerReadiness, registerStorageHealth } from './storage-health.js';
import { registerAuthoring } from './authoring-routes.js';
import { createSetAsideClearanceSignal } from '../application/runs/index.js';
import { openObjectStoreHealth, type OpenedObjectStore } from './object-store-health.js';
import type { ArtefactStoreBinding } from './store-binding.js';
import { installationStatusSource, statusReader, type StatusMonitors } from './installation-status-source.js';
import { openDataRootHealth, type DataRootHealth } from './data-root-health.js';
import { applicationMode, type HistoricalOptions } from './historical.js';
import { upgradeFacts } from './upgrade-fence.js';
import { guardAdmission } from './storage-admission.js';
import type { UpgradeGate } from './upgrade-gate.js';
import { openBackendServing, type BackendServingLease } from './recovery-control/index.js';
import { registerRetentionRoutes } from '../adapters/inbound/http/retention/index.js';
import { registerInstallationStatusRoutes } from '../adapters/inbound/http/installation-status/index.js';
import { registerRuntimePoolRoutes } from '../adapters/inbound/http/runtime-pool/index.js';
import { openHistoryIndex } from './history-index.js';
import type { RunHistoryIndexerState } from '../ports/run-history.js';
import type { LocalSession } from '../adapters/inbound/http/session/index.js';
import type { OidcSettings } from '../adapters/inbound/http/session/oidc-client.js';
import { captureLocalAccess, captureOriginAccess } from './local-access.js';
import { createRunComparisonService } from '../application/run-comparison/index.js';
import { registerRunComparisonRoutes } from '../adapters/inbound/http/run-comparison/index.js';
import { createRunLiveMetricsService } from '../application/run-live-metrics/index.js';
import { registerRunLiveMetricRoutes } from '../adapters/inbound/http/run-live-metrics/index.js';
import { createRunMetricsService } from '../application/run-metrics/index.js';
import { registerRunMetricRoutes } from '../adapters/inbound/http/run-metrics/index.js';
import { captureAgentRuntime, agentMetadata, openAgentRuntime } from './agent-runtime.js';
import type { AgentRuntime, AgentRuntimeOptions } from './agent-runtime.js';
import type { RuntimePollerState } from './runtime-poller.js';
import { closeApplicationStore, throwCloseFailures } from './application-close.js';
import { downloadRoutes, type ReadView } from './download-routes.js';
import { createHash, randomUUID } from 'node:crypto';
import { encodeJson } from '@beetle/contracts';
import { API_MAXIMUM_JSON_BYTES, apiSchemas } from '@beetle/contracts/api';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { createApiServer } from '../adapters/inbound/http/api-errors.js';
import { configureSchemaCompilers } from '../adapters/inbound/http/schema-compilers.js';
import { workspaceVisibility } from '../adapters/inbound/http/workspace-visibility.js';
import { registerAccessHooks } from '../adapters/inbound/http/access/audit-hook.js';
import { registerAccessRoutes } from '../adapters/inbound/http/access/routes.js';
import { captureLocalExternalOrigin } from '../adapters/inbound/http/session/index.js';
import { storageChecker } from '../adapters/inbound/http/installation-status/storage-check.js';
import { probeDataRoot } from '../adapters/outbound/storage-probe/index.js';
import { openMetadata } from '../adapters/outbound/sqlite/index.js';
import type { Metadata, MetadataOptions, RuntimeObservation } from '../adapters/outbound/sqlite/index.js';
import { metadataErrorOptions } from './metadata-errors.js';
import { openInputRuntime, type InputRuntime } from './input-runtime.js';
import type { InputMaintenanceState } from './input-maintenance.js';
import { registerInputRoutes, type InputHttp } from '../adapters/inbound/http/inputs/index.js';

export interface ApplicationOptions {
  readonly onStorageFailure?: (error: unknown) => void;
  readonly configurationCheck?: () => Promise<void>;
  readonly externalOrigin: string;
  readonly historical?: HistoricalOptions;
  readonly recoveryControl?: { readonly path: string; readonly installationId: string };
  readonly localAccess?: 'paired' | 'automatic';
  /** Decision 032: 'network' also admits one canonical HTTPS origin on another host. */
  readonly access?: 'local' | 'network';
  /** Decision 058: the OIDC provider; required with network access, refused without it. */
  readonly oidc?: OidcSettings;
  /** Decision 035: 'loopback-proxy' when the listener serves only the bundled frontend proxy. */
  readonly ingress?: 'socket' | 'loopback-proxy';
  readonly metadata: MetadataOptions;
  readonly agent?: AgentRuntimeOptions;
  /** Canonical installation-owned child of the private data directory. */
  readonly inputsDirectory?: string;
  /** Set only from the installer's configuration selector while an offline upgrade awaits activation. */
  readonly upgradeFence?: string;
  readonly upgradeControl?: string; // Data directory of the upgrade control; absent, no drain or activation.
  readonly release?: string;
  readonly nativeLogDays?: number; // Decision 046: raw k6 log read window in days; default 90, 0 off.
  /** Decision 044: the selector's external artefact store, already compared with the environment. */
  readonly artefactStore?: ArtefactStoreBinding;
}
export interface Application {
  readonly server: FastifyInstance;
  /** For explicit local startup output only; never an HTTP response. */
  readonly bootstrapToken: string;
  readonly updateRuntime: (observation: RuntimeObservation | null) => Promise<null>;
  readonly inputRecoveryState: () => InputMaintenanceState | 'disabled';
  readonly runtimeState: () => RuntimePollerState | 'disabled';
  readonly historySummaryState: () => RunHistoryIndexerState | 'disabled';
  /** The `getInstallationStatus` snapshot, read in process (telemetry export, decision 045). */
  readonly installationStatus: ReturnType<typeof installationStatusSource>;
  readonly close: () => Promise<void>;
}
const digest = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** Local session, authoring and installation-owned input composition. */
export async function openApplication(options: ApplicationOptions): Promise<Application> {
  return new ApplicationOwner(options).open();
}

class ApplicationOwner {
  private readonly mode: ReturnType<typeof applicationMode>;
  private readonly inputsDirectory: ApplicationOptions['inputsDirectory'];
  private readonly agent: ReturnType<typeof captureAgentRuntime> | undefined;
  private readonly configuredMetadata: MetadataOptions;
  private readonly server: FastifyInstance;
  private recovery: BackendServingLease | undefined;
  private session: LocalSession | undefined;
  private metadata: Metadata | undefined;
  private agentRuntime: AgentRuntime | undefined;
  private metricHttp: ReturnType<typeof metricRoutes> | undefined;
  private artifactHttp: { close(): Promise<void> } | undefined;
  private historicalInputs: ReturnType<HistoricalOptions['openInputs']>;
  private inputRuntime: InputRuntime | undefined;
  private inputHttp: InputHttp | undefined;
  private objectStore: OpenedObjectStore | undefined;
  private dataRoot: DataRootHealth | undefined;
  private closing: Promise<void> | undefined;
  constructor(private readonly options: ApplicationOptions) {
    this.mode = applicationMode(options);
    const { externalOrigin, metadata: metadataOptions, inputsDirectory, agent: requestedAgent } = options;
    captureLocalAccess(options.localAccess);
    captureLocalExternalOrigin(externalOrigin, captureOriginAccess(options.access));
    if ((options.access === 'network') !== (options.oidc !== undefined))
      throw new TypeError('Network access requires OIDC');
    this.inputsDirectory = inputsDirectory;
    this.agent =
      requestedAgent === undefined ? undefined : captureAgentRuntime(requestedAgent, metadataOptions, inputsDirectory);
    this.configuredMetadata = agentMetadata(metadataOptions, this.agent);
    this.server = createApiServer(metadataErrorOptions);
  }
  private closeSession() {
    return this.session?.close();
  }
  private closeMetrics() {
    return this.metricHttp?.close();
  }
  private closeArtifacts() {
    return this.artifactHttp?.close();
  }
  private readView() {
    return this.mode.reads(this.agentRuntime);
  }
  private async openDataRoot(): Promise<DataRootHealth | undefined> {
    const agent = this.agent;
    return agent ? openDataRootHealth(agent.dataRoot, agent.connection.configuration.freeSpaceReserveBytes) : undefined;
  }
  private monitors(): StatusMonitors {
    return { objectStore: this.objectStore?.health, dataRoot: () => this.dataRoot };
  }
  private async openAdmission() {
    const binding = this.options.artefactStore;
    if (binding) this.objectStore = await openObjectStoreHealth(binding, (e) => this.options.onStorageFailure?.(e));
    const low = () => this.dataRoot?.level() ?? null;
    return guardAdmission(this.server, this.options, { store: this.objectStore?.health, low });
  }
  async open(): Promise<Application> {
    try {
      this.mode.protect(this.server);
      this.recovery = await servingControl(this.options);
      const gate = await this.openAdmission();
      configureSchemaCompilers(this.server, {
        schemas: apiSchemas,
        encodeJson,
        maximumResponseBytes: API_MAXIMUM_JSON_BYTES,
      });
      this.metadata = await openMetadata({ ...this.configuredMetadata, onFailure: this.options.onStorageFailure });
      const store = this.metadata;
      this.session = await this.mode.session(store.localSessions, store.access);
      this.historicalInputs = this.mode.inputs(store.inputs);
      if (this.inputsDirectory !== undefined)
        this.inputRuntime = await openInputRuntime(this.inputsDirectory, store.inputs, this.objectStore?.output);
      // Decision 064: a clearance reaches the running deletion lanes at once, without a restart.
      const clearances = createSetAsideClearanceSignal();
      if (this.agent)
        this.agentRuntime = await openAgentRuntime(this.agent, store, this.objectStore?.output, clearances);
      this.dataRoot = await this.openDataRoot();
      registerAccessHooks(this.server, this.mode.historical ? undefined : store.access);
      this.session.registerRoutes(this.server);
      const publicAuthorize = workspaceVisibility(this.session.authorize, store, this.mode.historical);
      this.registerAccess(publicAuthorize, store);
      registerAuthoring(this.server, store, publicAuthorize, clearances);
      this.artifactHttp = downloadRoutes(
        this.server,
        store,
        this.readView(),
        publicAuthorize,
        this.options.nativeLogDays,
      );
      this.metricHttp = metricRoutes(this.server, store, this.readView(), publicAuthorize, this.mode.historical);
      registerRetentionRoutes(this.server, {
        driverState: () => this.agentRuntime?.cleanupState() ?? 'disabled',
        store: store.retention,
        newId: randomUUID,
        now: () => new Date().toISOString(),
        authorize: publicAuthorize,
      });
      registerInstallationStatusRoutes(this.server, {
        reader: statusReader(store, this.monitors()),
        agent: () => this.agentRuntime?.agentStatus?.() ?? null,
        authorize: publicAuthorize,
        nowMs: () => Date.now(),
        upgrade: upgradeFacts(this.options),
        gate,
        storageCheck: storageChecker(this.agent && probeDataRoot.bind(undefined, this.agent.dataRoot)),
      });
      registerRuntimePoolRoutes(this.server, store, () => this.agentRuntime?.runtimePool ?? null, publicAuthorize);
      const inputs = readInputs(this.historicalInputs, this.inputRuntime);
      const inputRoutes = { newId: randomUUID, authorize: publicAuthorize, gate };
      if (inputs) this.inputHttp = registerInputRoutes(this.server, { inputs, ...inputRoutes });
      this.server.addHook('onClose', async () => {
        this.closeSession();
        const readers = await Promise.allSettled([
          Promise.resolve().then(() => this.inputHttp?.close()),
          this.closeMetrics(),
          this.closeArtifacts(),
        ]);
        const storage = await Promise.allSettled([closeApplicationStore(this.agentRuntime, this.inputRuntime, store)]);
        throwCloseFailures([...readers, ...storage]);
        await this.historicalInputs?.close();
        await this.mode.close();
        await this.objectStore?.health.close();
        await this.dataRoot?.close();
        this.recovery?.close();
      });
      return await this.finish(store, this.session!, gate);
    } catch (error) {
      return this.failed(error);
    }
  }
  /** Decision 077: the access operations exist only where there are users to manage (not in a history viewer). */
  private registerAccess(authorize: onRequestAsyncHookHandler, store: Metadata): void {
    if (!this.mode.historical) registerAccessRoutes(this.server, authorize, store.access);
  }
  private async finish(store: Metadata, session: LocalSession, gate: UpgradeGate): Promise<Application> {
    const storage = () =>
      store.storageStatus() === 'unavailable' ? 'unavailable' : this.closing ? 'closing' : store.storageStatus();
    const stall = combinedStall(this.objectStore?.health);
    registerStorageHealth(this.server, storage, () => store.storageLatency(), stall);
    const refusal = readinessRefusal(this.objectStore?.health, () => this.dataRoot?.level());
    registerReadiness(this.server, storage, () => gate.closed(), refusal);
    await this.server.ready();
    return Object.freeze({
      server: this.server,
      bootstrapToken: session.bootstrapToken,
      inputRecoveryState: () => this.inputRuntime?.recoveryState() ?? 'disabled',
      runtimeState: () => this.agentRuntime?.state() ?? 'disabled',
      historySummaryState: () => this.metricHttp?.historySummaryState() ?? 'disabled',
      installationStatus: installationStatusSource(
        store,
        () => this.agentRuntime?.agentStatus?.() ?? null,
        this.monitors(),
      ),
      updateRuntime: (observation: RuntimeObservation | null) => store.updateRuntime(observation),
      close: () => this.close(),
    });
  }
  private close(): Promise<void> {
    this.closeSession();
    const metrics = this.closeMetrics();
    const downloads = this.closeArtifacts();
    if (!this.closing) {
      this.closing = Promise.resolve().then(async () => {
        const readers = await Promise.allSettled([metrics, downloads]);
        const results = await Promise.allSettled([
          Promise.resolve().then(() => this.inputHttp?.close()),
          Promise.resolve().then(() => this.agentRuntime?.close()),
          Promise.resolve().then(() => this.inputRuntime?.close()),
          Promise.resolve().then(() => this.server.close()),
        ]);
        throwCloseFailures([...readers, ...results]);
      });
    }
    return this.closing;
  }
  private async failed(error: unknown): Promise<never> {
    this.closeSession();
    const readers = await Promise.allSettled([this.closeMetrics(), this.closeArtifacts()]);
    const resources = await Promise.allSettled([
      Promise.resolve().then(() => this.inputHttp?.close()),
      Promise.resolve().then(() => this.agentRuntime?.close()),
      Promise.resolve().then(() => this.inputRuntime?.close()),
      Promise.resolve().then(() => this.server.close()),
    ]);
    const store = await Promise.allSettled([this.metadata?.abort()]);
    try {
      throwCloseFailures([...readers, ...resources, ...store]);
      await this.historicalInputs?.close();
      await this.mode.close();
      await this.objectStore?.health.close();
      await this.dataRoot?.close();
      this.recovery?.close();
    } catch (cleanup) {
      throwCloseFailures([
        { status: 'rejected', reason: error },
        { status: 'rejected', reason: cleanup },
      ]);
    }
    throw error;
  }
}

function metricRoutes(
  server: FastifyInstance,
  store: Metadata,
  agent: ReadView | undefined,
  authorize: onRequestAsyncHookHandler,
  historical: boolean,
) {
  const historyService = createRunMetricsService({
    artifacts: store.runArtifacts,
    ...(agent?.publishedBytes ? { bytes: agent.publishedBytes } : {}),
    createDigest: () => {
      const hash = createHash('sha256');
      return {
        update: (bytes) => {
          hash.update(bytes);
        },
        hex: () => hash.digest('hex'),
      };
    },
  });
  const index = openHistoryIndex(
    store,
    !historical && agent?.publishedBytes ? historyService : undefined,
    async (problem) => {
      server.log.error({ code: 'history_summary_index_failure', problem }, 'History summary indexing failed');
    },
  );
  const history = registerRunMetricRoutes(server, {
    authorize,
    service: historyService,
    stoppedHistory: store.stoppedHistory,
  });
  const comparisons = registerRunComparisonRoutes(server, {
    authorize,
    service: createRunComparisonService({
      runs: store.runs,
      results: store.results,
      suites: store.suites,
      metrics: historyService,
      digest,
    }),
  });
  const live = registerRunLiveMetricRoutes(server, {
    authorize,
    service: createRunLiveMetricsService({
      executions: store.executions,
      ...(agent?.liveMetrics ? { gateway: { liveMetrics: agent.liveMetrics } } : {}),
      hash: digest,
      monotonic: () => performance.now(),
    }),
  });
  const liveHistory = registerRunLiveHistoryRoutes(server, {
    authorize,
    service: createRunLiveHistoryService({
      executions: store.executions,
      ...(agent?.liveHistory ? { gateway: { liveHistory: agent.liveHistory } } : {}),
      interim: store.liveHistory,
      hash: digest,
    }),
  });
  return {
    historySummaryState: index.state,
    close: async () => {
      throwCloseFailures(
        await Promise.allSettled([
          index.close(),
          history.close(),
          live.close(),
          liveHistory.close(),
          comparisons.close(),
        ]),
      );
    },
  };
}

async function servingControl(options: ApplicationOptions): Promise<BackendServingLease | undefined> {
  const control = options.recoveryControl;
  const lease = control ? openBackendServing(control.path, control.installationId) : undefined;
  try {
    await options.configurationCheck?.();
    return lease;
  } catch (error) {
    lease?.close();
    throw error;
  }
}
function readInputs(history: ReturnType<HistoricalOptions['openInputs']>, runtime: InputRuntime | undefined) {
  return history ?? runtime?.inputs;
}
