import { RunSecrets } from '../run-secrets/index.js';
import { drain, type Close } from './runtime-close.js';
import { captureRuntimeOptions } from './runtime-options.js';
import { RetirementServices } from './retirement-services.js';
import type { RetirementRequest } from '@beetle/contracts/output-retirement';
import type { TaskPlanObservation } from '../task-inventory/index.js';
import type { RuntimeAbsent } from '../runtime-retirement/index.js';
import type { ProducerBarrier } from '../producer-retirement/index.js';
import type { Operation } from '../backends/docker/index.js';
import { EngineCallback } from './engine-callback.js';
import { ProducerGate } from '../producer-gate/index.js';
import { installedLiveMetricApproval } from './live-metrics.js';
import { performance } from 'node:perf_hooks';
import { encodeJson } from '@beetle/contracts';
import { type PoolConfiguration, addResources } from '../admission/index.js';
import { openJournal, type Journal } from '../journal/index.js';
import { InstallationStateError, openServingState, type ServingState } from '../installation-state/index.js';
import {
  verifyInstallation,
  stagingVolume,
  NamespaceBinding,
  NamespaceBindingError,
  boundRootNamespace,
  type Stager,
  type VerifiedRoot,
} from '../staging/index.js';
import { Supervisor } from '../supervisor/index.js';
import { withStagingVolume } from '../catalog/index.js';
import { createInstallationController, type InstallationController } from '../installation/index.js';
import { createOutputGuard, type OutputGuard } from '../guard/index.js';
import { createTimeoutGuard, type TimeoutGuard } from '../timeout/index.js';
import {
  createObservationPublisher,
  createResourceObserver,
  procfsCounters,
  sysfsThermal,
  type ObservationPublisher,
  type ResourceObserver,
} from '../observation/index.js';
import { AdmissionWaits, createScheduler, type Scheduler } from '../scheduler/index.js';
import { createOutputSourceReader } from '../output-transfer/index.js';
import { readLiveHistory } from '../collection/live-history/index.js';
import { readOutputRange } from '../collection/output/index.js';
import { AgentHttpError, createAgentServer } from '../transport/index.js';
import type { FastifyInstance } from 'fastify';
import { runtimeCapabilityView } from './capabilities.js';
import { CapacityPolicyService } from './capacity-policy.js';
import { installationStatePath } from './authority-state.js';
import { EngineImages, verifyInstalledImages } from './installed-images.js';
import { AgentRuntimeError, type AgentRuntime, type AgentRuntimeOptions, type ReconcileRuntime } from './types.js';
import { reconcileHandle } from './reconcile-handle.js';
import { CapabilityHealth } from './capability-health.js';
import { runtimeStatus, sensorStatus } from './runtime-status.js';
import { createStagers } from './runtime-stagers.js';
import { receivedInputs } from './received-inputs.js';
type Mode = 'serve' | 'reconcile';
let owner: RuntimeOwner | undefined;
/** One retained owner covers initialization, service originals and failed cleanup. */
class RuntimeOwner {
  private readonly secrets = new RunSecrets();
  private gate: ProducerGate | undefined;
  private services?: RetirementServices;
  private authorityState?: ServingState;
  private authorityCleanupUnknown = false;
  private journal?: Journal;
  private namespace?: NamespaceBinding;
  private supervisor?: Supervisor;
  private installation?: InstallationController;
  private output?: OutputGuard;
  private timeout?: TimeoutGuard;
  private observer?: ResourceObserver;
  private publisher?: ObservationPublisher;
  private capabilityHealth?: CapabilityHealth;
  private scheduler?: Scheduler;
  private policy?: CapacityPolicyService;
  private server?: FastifyInstance;
  private callback?: EngineCallback;
  private readonly stagers = new Map<object, Stager>();
  private readonly waits = new AdmissionWaits();
  private closed = false;
  private closing?: Promise<void>;
  async open(input: AgentRuntimeOptions, mode: Mode): Promise<void> {
    const captured = captureRuntimeOptions(input);
    this.check(captured);
    const authorityState = this.openAuthority(installationStatePath(captured.journal.path));
    await captured.configurationCheck?.();
    const verified = await verifyInstallation({
      configuration: captured.installation,
      transport: captured.transport,
      operation: { deadline: performance.now() + 30_000, ...(captured.signal ? { signal: captured.signal } : {}) },
    });
    this.check(captured);
    if (!verified.ok) throw new AgentRuntimeError('startup');
    // Engine plans mount staging the way the agent's own root is mounted (decision 037).
    const callback = (this.callback = new EngineCallback(captured, () => this.installation));
    const staged = withStagingVolume(captured.catalog, stagingVolume(verified.value));
    const options = { ...captured, catalog: callback.catalog(staged) };
    if (
      !(await verifyInstalledImages({
        catalog: options.catalog,
        transport: options.transport,
        expectedDaemonId: options.installation.expectedDaemonId,
        operation: { deadline: performance.now() + 30_000, ...(options.signal ? { signal: options.signal } : {}) },
      }))
    )
      throw new AgentRuntimeError('startup');
    this.check(options);
    this.journal = await openJournal({ ...options.journal, onFailure: options.onStorageFailure });
    this.check(options);
    const authority = await this.journal.journalAuthority();
    this.check(options);
    authorityState.assertJournalAuthority(authority);
    this.namespace = new NamespaceBinding({
      root: verified.value,
      journal: this.journal.stagingNamespace,
      journalAuthority: authority,
      operation: { deadline: performance.now() + 30_000, ...(options.signal ? { signal: options.signal } : {}) },
    });
    await this.namespace.bind();
    this.check(options);
    const configuration = JSON.parse(
      encodeJson(
        { ...options.configuration, profiles: options.catalog.engines.map((engine) => engine.approved) },
        65_536,
      ),
    ) as PoolConfiguration;
    // Offline reconciliation never changes pool policy and starts no guard, publisher or scheduler.
    if (mode === 'reconcile') return this.compose(options, configuration, verified.value, authority, mode);
    await this.journal.admission({ kind: 'configure', configuration });
    this.check(options);
    // The installed policy is the baseline; a live adopted CPU/memory pool overlays it (resources.md).
    this.policy = await CapacityPolicyService.open((input) => this.journal!.admission(input));
    this.check(options);
    this.compose(options, this.policy.configuration(), verified.value, authority, mode);
    this.check(options);
    await this.callback!.start(options.catalog);
    this.output!.start();
    this.timeout!.start();
    this.publisher!.start();
    this.scheduler!.start();
    this.services!.startReaper(this.supervisor!);
  }
  reconcileHandle(): ReconcileRuntime {
    return reconcileHandle(this.journal!, this.services!.cleanup, () => this.close());
  }
  handle(): AgentRuntime {
    const services = this.services!;
    const retirement = Object.freeze({
      retire: (input: unknown) => services.retirement.retire(input),
      status: () => services.retirement.status(),
    });
    const retiredRuntime = Object.freeze({
      retire: (producer: ProducerBarrier, operation: Operation) => services.retiredRuntime.retire(producer, operation),
      status: () => services.retiredRuntime.status(),
    });
    const cleanup = Object.freeze({
      tick: (request: RetirementRequest, operation: Operation) => services.cleanup.tick(request, operation),
      status: () => services.cleanup.status(),
    });
    const nativeReceipt = Object.freeze({
      finalize: (token: RuntimeAbsent, operation: Operation) => services.nativeReceipt.finalize(token, operation),
      status: () => services.nativeReceipt.status(),
    });
    const nativeRemoval = Object.freeze({
      step: (token: RuntimeAbsent, operation: Operation) => services.nativeRemoval.step(token, operation),
      status: () => services.nativeRemoval.status(),
    });
    const taskInventory = Object.freeze({
      persist: (token: TaskPlanObservation, operation: Operation) => services.taskInventory.persist(token, operation),
      prepare: (token: RuntimeAbsent, operation: Operation) => services.taskInventory.prepare(token, operation),
      status: () => services.taskInventory.status(),
    });
    return Object.freeze({
      server: this.server!,
      initial: this.publisher!.initial,
      retirement,
      retiredRuntime,
      taskInventory,
      nativeRemoval,
      nativeReceipt,
      cleanup,
      status: () => this.status(),
      close: () => this.close(),
    });
  }
  private openAuthority(path: string): ServingState {
    try {
      return (this.authorityState = openServingState(path));
    } catch (error) {
      // A failed native acquisition cleanup may retain a handle inside the control store.
      this.authorityCleanupUnknown =
        !(error instanceof InstallationStateError) ||
        !['owned', 'recovery_required', 'invalid_input'].includes(error.code);
      throw error;
    }
  }
  private check(options: AgentRuntimeOptions): void {
    if (this.closed || options.signal?.aborted) throw new AgentRuntimeError('closed');
  }
  private compose(
    options: AgentRuntimeOptions,
    configuration: PoolConfiguration,
    root: VerifiedRoot,
    journalAuthority: string,
    mode: Mode,
  ): void {
    const journal = this.journal!;
    const gate = (this.gate = new ProducerGate({
      journal: journal.retirements,
      namespaceIdentity: boundRootNamespace(root).namespaceIdentity,
    }));
    const transport = options.transport;
    const engines = this.callback!.provider(transport);
    const liveApproval = installedLiveMetricApproval(options.catalog);
    const supervisor = (this.supervisor = new Supervisor({
      journal,
      liveMetricApproval: liveApproval,
      liveHistoryReader: readLiveHistory,
      requireResourceTelemetry: true,
      installationId: options.installation.installationId,
      backendFactory: engines,
    }));
    createStagers(this.stagers, this.secrets.inOptions(options), root, journal, gate);
    const overhead = addResources(configuration.controlReserve, configuration.headroom);
    this.output = this.callback!.guard(
      createOutputGuard({
        root,
        minimumFreeBytes: Math.max(options.minimumFreeBytes, overhead.outputBytes + overhead.stagingBytes),
        stop: (key, reason) => this.installation!.stop(key, reason),
      }),
    );
    this.timeout = createTimeoutGuard({ stop: (key, reason) => this.installation!.stop(key, reason) });
    this.installation = createInstallationController({
      journal,
      gate,
      catalog: options.catalog,
      supervisor,
      guard: this.output,
      timeout: this.timeout,
      stoppedHistoryApproval: liveApproval,
      imageMissing: new EngineImages(options).missing,
      secrets: this.secrets.forInstallation(options.catalog),
      stagerFor: (engine) => {
        const stager = this.stagers.get(engine);
        if (!stager) throw new AgentRuntimeError('startup');
        return stager;
      },
    });
    this.services = new RetirementServices({
      journal,
      gate,
      root,
      catalog: options.catalog,
      transport,
      provider: engines,
      installation: this.installation,
    });
    if (mode === 'reconcile') return;
    const sensors = { hostCounters: procfsCounters(), thermal: sysfsThermal() };
    this.observer = createResourceObserver({ root, transport, configuration, ...sensors });
    this.publisher = createObservationPublisher({
      journal,
      observer: this.observer,
      output: this.output,
      timeout: this.timeout,
      ...(options.onStorageFailure ? { onFailure: options.onStorageFailure } : {}),
    });
    this.capabilityHealth = new CapabilityHealth({ publisher: this.publisher, guards: [this.output, this.timeout] });
    this.scheduler = createScheduler({ journal, installation: this.installation, onProgress: this.waits.record });
    this.createServer(options, journalAuthority, supervisor, gate);
  }
  private createServer(
    options: AgentRuntimeOptions,
    journalAuthority: string,
    supervisor: Supervisor,
    gate: ProducerGate,
  ): void {
    const journal = this.journal!;
    const published = () => (this.closed ? null : (this.publisher?.snapshot() ?? null));
    const view = runtimeCapabilityView(options, journalAuthority, this.policy!, published);
    this.server = createAgentServer({
      settlement: this.services!.settlement,
      cleanup: this.services!.cleanup,
      credential: options.credential,
      journalAuthority,
      journal,
      installation: this.installation!,
      health: () =>
        journal.storageStatus() === 'unavailable' ? 'unavailable' : this.closed ? 'closing' : journal.storageStatus(),
      liveHistory: (key, operation) => supervisor.readLiveHistory(key, operation),
      liveMetrics: (key, operation) => supervisor.readLiveMetrics(key, operation),
      outputs: createOutputSourceReader({ journal, gate, readRange: readOutputRange }),
      absences: journal,
      deliveries: journal,
      capabilities: () => view.capabilities(),
      capabilityGap: () => (this.closed ? null : (this.capabilityHealth?.unhealthy() ?? null)),
      sensors: () => sensorStatus(this.closed ? undefined : this.publisher),
      capacityPolicy: (change) => this.policy!.request(change),
      admissionWaits: this.waits,
      runSecrets: this.secrets,
      ...receivedInputs(options, journal),
    });
    this.server.addHook('onRequest', async (request) => {
      if (this.closed && request.routeOptions.url !== '/healthz')
        throw new AgentHttpError(503, 'budget_unavailable', 'transport');
    });
  }
  private status() {
    return runtimeStatus({
      closed: this.closed,
      publisher: this.publisher,
      guard: this.output,
      retainedActors: this.supervisor!.size,
      scheduler: this.scheduler!.status(),
    });
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.services?.stop();
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    this.closing = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void this.shutdown().then(resolve, reject);
    return this.closing;
  }
  private executionCloses(): Close[] {
    const first: Close[] = [];
    if (this.namespace) first.push(() => this.namespace!.close());
    if (this.server) first.push(() => this.server!.close());
    if (this.callback) first.push(() => this.callback!.close());
    if (this.policy) first.push(() => this.policy!.close());
    if (this.publisher) first.push(() => this.publisher!.close());
    if (this.scheduler) first.push(() => this.scheduler!.close());
    if (this.installation) first.push(() => this.installation!.close());
    for (const stager of this.stagers.values()) first.push(() => stager.close());
    if (this.gate) first.push(() => this.closeRetirement());
    return first;
  }
  private async closeRetirement(): Promise<void> {
    const closed = this.services ? await this.services.close() : await drain([() => this.gate!.close()]);
    if (!closed) throw new AgentRuntimeError('cleanup');
  }
  private monitoringCloses(): Close[] {
    const guards: Close[] = [];
    if (this.supervisor) guards.push(() => this.supervisor!.closeTelemetry());
    if (this.output) guards.push(() => this.output!.close());
    if (this.timeout) guards.push(() => this.timeout!.close());
    if (this.observer) guards.push(() => this.observer!.close());
    this.capabilityHealth?.close();
    return guards;
  }
  private async shutdown(): Promise<void> {
    const primary = await drain(this.executionCloses());
    const monitored = await drain(this.monitoringCloses());
    if (!primary || !monitored || this.authorityCleanupUnknown) throw new AgentRuntimeError('cleanup');
    try {
      await this.journal?.close();
    } catch {
      throw new AgentRuntimeError('cleanup');
    }
    try {
      this.authorityState?.close();
    } catch {
      throw new AgentRuntimeError('cleanup');
    }
    if (owner === this) owner = undefined;
  }
}
async function openOwner(options: AgentRuntimeOptions, mode: Mode): Promise<RuntimeOwner> {
  if (owner) throw new AgentRuntimeError('busy');
  const current = new RuntimeOwner();
  owner = current;
  try {
    await current.open(options, mode);
    return current;
  } catch (error) {
    await current.close();
    throw new AgentRuntimeError(error instanceof NamespaceBindingError ? 'recovery_required' : 'startup', {
      cause: error,
    });
  }
}
/** Executable owns transport construction and listening; all execution components are bound here. */
export async function openAgentRuntime(options: AgentRuntimeOptions): Promise<AgentRuntime> {
  return (await openOwner(options, 'serve')).handle();
}
/**
 * Offline reconciliation (decision 030): the same process owner, installation, journal and namespace
 * checks as serving, then only the retirement chain. No server, scheduler, publisher or guard runs.
 */
export async function openReconcileRuntime(options: AgentRuntimeOptions): Promise<ReconcileRuntime> {
  return (await openOwner(options, 'reconcile')).reconcileHandle();
}
