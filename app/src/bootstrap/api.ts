import { openSecretVault } from '../adapters/outbound/secrets/vault.js';
import type { SecretVault } from '../ports/secret-vault.js';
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
import type { RunHistoryIndexerState } from '../ports/run-history.js';
import type { LocalSession } from '../adapters/inbound/http/session/index.js';
import type { OidcSettings } from '../adapters/inbound/http/session/oidc-client.js';
import { captureLocalAccess, captureOriginAccess } from './local-access.js';
import { captureAgentRuntime, agentMetadata, openAgentRuntime } from './agent-runtime.js';
import { RemoteAgents } from './remote-agents/index.js';
import { agentUpgrade, serveUpgrades } from './remote-agents/upgrades.js';
import { registerAgents } from './agent-routes.js';
import type { AgentLinkSettings } from './remote-agents/index.js';
import type { AgentRuntime, AgentRuntimeOptions } from './agent-runtime.js';
import type { RuntimePollerState } from './runtime-poller.js';
import { startAuditCleanup } from '../application/audit-cleanup/index.js';
import { closeApplicationStore, throwCloseFailures } from './application-close.js';
import { downloadRoutes } from './download-routes.js';
import { metricRoutes } from './metric-routes.js';
import { randomUUID } from 'node:crypto';
import { encodeJson } from '@beetle/contracts';
import { API_MAXIMUM_JSON_BYTES, apiSchemas } from '@beetle/contracts/api';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { createApiServer } from '../adapters/inbound/http/api-errors.js';
import { configureSchemaCompilers } from '../adapters/inbound/http/schema-compilers.js';
import { workspaceVisibility } from '../adapters/inbound/http/workspace-visibility.js';
import { registerAccessHooks } from '../adapters/inbound/http/access/audit-hook.js';
import { registerAccessRoutes } from '../adapters/inbound/http/access/routes.js';
import { MCP_PATH, registerMcp } from '../adapters/inbound/mcp/index.js';
import { oauthAddresses, registerOAuth } from '../adapters/inbound/http/oauth/index.js';
import { RELAY_HEADER, RELAY_MARK } from '../adapters/inbound/http/access/relay.js';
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
  /** Decision 082: the address MCP clients use; the external origin when absent. */
  readonly mcpOrigin?: string;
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
  /** Decision 088: the key file for secrets; `provided`: the operator named it, so Lab never creates it. */
  readonly secretsKey?: { readonly path: string; readonly provided: boolean };
  /** Decision 078: the link remote agents dial; absent, there is none. */
  readonly agentLink?: AgentLinkSettings;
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
  private remoteAgents: RemoteAgents | undefined;
  private vault!: SecretVault;
  private metricHttp: ReturnType<typeof metricRoutes> | undefined;
  private auditCleanup: ReturnType<typeof startAuditCleanup> | undefined;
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
    const upgrades = options.agentLink?.web && this.agent ? { takesUpgrade: agentUpgrade } : {};
    this.server = createApiServer({ ...metadataErrorOptions, ...upgrades });
  }
  private closeSession() {
    return this.session?.close();
  }
  private async closeMetrics() {
    throwCloseFailures(await Promise.allSettled([this.auditCleanup?.close(), this.metricHttp?.close()]));
  }
  private closeArtifacts() {
    return this.artifactHttp?.close();
  }
  private readView() {
    return { ...this.mode.reads(this.agentRuntime), ...(this.agent ? { dataRoot: this.agent.dataRoot } : {}) };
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
      await this.openAgents(store, clearances);
      serveUpgrades(this.server, this.remoteAgents);
      this.dataRoot = await this.openDataRoot();
      registerAccessHooks(this.server, this.mode.historical ? undefined : store.access);
      this.session.registerRoutes(this.server);
      this.registerAssistants(store, this.session.authorize);
      const publicAuthorize = workspaceVisibility(this.session.authorize, store, this.mode.historical);
      this.registerAccess(publicAuthorize, store);
      registerAuthoring(this.server, store, publicAuthorize, this.vault, clearances);
      this.artifactHttp = downloadRoutes(this.server, store, this.readView(), publicAuthorize, {
        historical: this.mode.historical,
        nativeLogDays: this.options.nativeLogDays,
      });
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
      if (this.remoteAgents) {
        const bundled = () => this.agentRuntime?.agentStatus?.() ?? null;
        registerAgents(this.server, store, this.remoteAgents, bundled, publicAuthorize);
      }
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
        const storage = await Promise.allSettled([
          this.closeAgents(() => closeApplicationStore(this.agentRuntime, this.inputRuntime, store)),
        ]);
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
  private async openAgents(store: Metadata, clearances: ReturnType<typeof createSetAsideClearanceSignal>) {
    this.vault = await openSecrets(store, this.options.secretsKey);
    const agent = this.agent;
    if (!agent) return;
    this.remoteAgents = await RemoteAgents.open({
      metadata: store,
      connection: agent.connection.configuration,
      dataRoot: agent.dataRoot,
      release: this.options.release,
      link: this.options.agentLink,
      behindProxy: this.options.ingress === 'loopback-proxy',
      bundled: () => this.agentRuntime?.agentStatus?.() ?? null,
      inputs: this.inputRuntime?.inputs,
      secrets: this.vault,
    });
    const route = this.remoteAgents.route;
    this.agentRuntime = await openAgentRuntime(
      { ...agent, secrets: this.vault },
      store,
      this.objectStore?.output,
      clearances,
      route,
    );
    await this.remoteAgents.listen();
  }
  /** Delivery stops before the connections it uses. */
  private async closeAgents(last: () => Promise<void> | undefined): Promise<void> {
    const delivery = await Promise.allSettled([Promise.resolve().then(last)]);
    const remotes = await Promise.allSettled([this.remoteAgents?.close()]);
    throwCloseFailures([...delivery, ...remotes]);
  }
  /** Decision 080: the MCP server; a history viewer has no tokens to call it with. */
  private registerAssistants(store: Metadata, authorize: onRequestAsyncHookHandler): void {
    if (this.mode.historical) return;
    const { externalOrigin, mcpOrigin } = this.options;
    const addresses = oauthAddresses(externalOrigin, mcpOrigin ?? externalOrigin, MCP_PATH);
    const relay = { name: RELAY_HEADER, value: RELAY_MARK };
    registerMcp(this.server, { externalOrigin, relay, resourceMetadata: addresses.resourceMetadata });
    const oauth = { store: store.access, addresses, authorize };
    registerOAuth(this.server, oauth, MCP_PATH);
  }
  /** Decision 077: the access operations exist only where there are users to manage (not in a history viewer). */
  private registerAccess(authorize: onRequestAsyncHookHandler, store: Metadata): void {
    if (this.mode.historical) return;
    registerAccessRoutes(this.server, authorize, store.access);
    this.auditCleanup = startAuditCleanup(store.access);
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
          this.closeAgents(() => this.agentRuntime?.close()),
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
      this.closeAgents(() => this.agentRuntime?.close()),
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

/** A missing or unusable key disables secrets only, so this never fails a start. */
function openSecrets(store: Metadata, key: ApplicationOptions['secretsKey']): Promise<SecretVault> {
  return openSecretVault({
    store: store.secrets,
    path: key?.path ?? '',
    provided: key?.provided ?? true,
    log: (line) => process.stderr.write(`${line}\n`),
  });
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
