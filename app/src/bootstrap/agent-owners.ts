import type { RunnerLiveHistoryGateway } from '../ports/run-live-history.js';
import type { RetentionDriverState } from '@beetle/contracts/api';
import type { OutputBinding } from '../domain/output-owner/index.js';
import type { RunnerLiveMetricGateway } from '../ports/run-live-metrics.js';
import type { OutputByteStore } from '../ports/output-bytes.js';
import { waitingRead } from './output-runtime/waiting-read.js';
import type { CapacitySource, RuntimeObservation } from '../ports/runtime.js';
import type { AgentStatusView } from '../ports/installation-status.js';
import type { RuntimePoolAgent } from '../ports/runtime-pool.js';
import type { RunnerGateway } from '../ports/runner.js';
import type { DeliveryRuntime } from '../ports/delivery.js';
import type { OutputRuntime } from '../ports/output-runtime.js';
import type { DeliveryMetadata } from './output-parent/capture.js';
import { captureDeliveryMetadata, captureGateway } from './output-parent/capture.js';
import { startDeliveryRuntime } from '../adapters/outbound/runner/index.js';
import { startRuntimePoller } from './runtime-poller.js';
import type { RuntimeFailureReason, RuntimePoller, RuntimePollerState } from './runtime-poller.js';
import { createRuntimePublisher } from './runtime-publication.js';
import type { RuntimePublisher } from './runtime-poller.js';
import { throwCloseFailures } from './application-close.js';
import { failureCodes } from './failure.js';

export interface AgentRuntime {
  readonly liveMetrics?: RunnerLiveMetricGateway['liveMetrics'];
  readonly liveHistory?: RunnerLiveHistoryGateway['liveHistory'];
  readonly publishedBytes?: Pick<OutputByteStore<OutputBinding>, 'read'>;
  /** In-memory last capacity sample outcome; informational, never dispatch authority. */
  readonly agentStatus?: () => AgentStatusView;
  /** Live CPU/memory pool requests, bound to the last observed journal authority. */
  readonly runtimePool?: RuntimePoolAgent;
  state(): RuntimePollerState;
  /** Advisory installation-wide availability; never native completion authority. */
  cleanupState(): RetentionDriverState;
  close(): Promise<void>;
}
interface OwnerOptions {
  readonly liveMetrics?: RunnerLiveMetricGateway['liveMetrics'];
  readonly liveHistory?: RunnerLiveHistoryGateway['liveHistory'];
  readonly source: CapacitySource;
  readonly gateway: RunnerGateway;
  readonly metadata: DeliveryMetadata;
  readonly openOutputs?: (onFailure: (error: unknown) => Promise<void>) => Promise<OutputRuntime>;
}

function stop(close: () => Promise<void> | undefined): Promise<void> {
  try {
    return Promise.resolve(close());
  } catch (error) {
    return Promise.reject(error);
  }
}

/** Owns the shared connection and its loops, never metadata itself. */
class AgentOwners implements AgentRuntime {
  private outputReadView: Pick<OutputByteStore<OutputBinding>, 'read'> | undefined;
  private poller: RuntimePoller | undefined;
  private delivery: DeliveryRuntime | undefined;
  private closeOutputs: OutputRuntime['close'] | undefined;
  private outputState: OutputRuntime['state'] | undefined;
  private closeDelivery: DeliveryRuntime['close'] | undefined;
  private readonly publish: RuntimePublisher;
  private readonly closeSource: CapacitySource['close'];
  private readonly closeGateway: RunnerGateway['close'];
  private closed = false;
  private deliveryFailed = false;
  private deliveryCodes: readonly string[] = [];
  private outputFailure: { error: unknown } | undefined;
  private producerFailure: RuntimeFailureReason | undefined;
  private deliveryDrain: Promise<PromiseSettledResult<void>[]> | undefined;
  private outputDrain: Promise<PromiseSettledResult<void>[]> | undefined;
  private revocation: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  constructor(private readonly options: OwnerOptions) {
    this.publish = createRuntimePublisher(options.metadata);
    this.closeSource = options.source.close.bind(options.source);
    this.closeGateway = options.gateway.close.bind(options.gateway);
  }
  async start(): Promise<void> {
    if (this.options.openOutputs) {
      const outputs = await this.options.openOutputs((error) => this.failOutputs(error));
      this.closeOutputs = outputs.close.bind(outputs);
      this.outputState = outputs.state.bind(outputs);
      if (outputs.publishedBytes) {
        const read = outputs.publishedBytes.read.bind(outputs.publishedBytes);
        this.outputReadView = Object.freeze({ read: waitingRead(read) });
      }
      if (this.outputFailure) throw this.outputFailure.error;
    }
    this.poller = startRuntimePoller({
      source: this.options.source,
      publish: (observation) => this.publishCapacity(observation),
      onFailure: (reason) => this.failProducer(reason),
    });
    this.delivery = startDeliveryRuntime({
      store: this.options.metadata.dispatch,
      events: this.options.metadata.events,
      runs: this.options.metadata.runs,
      gateway: this.options.gateway,
      onFailure: (error) => this.failDelivery(error),
    });
    this.closeDelivery = this.delivery.close.bind(this.delivery);
    if (this.deliveryFailed || this.outputFailure) void this.stopDelivery();
  }
  handle(): AgentRuntime {
    if (this.outputFailure) throw this.outputFailure.error;
    return Object.freeze({
      ...(this.options.liveHistory
        ? {
            liveHistory: ((identity, signal) =>
              this.closed
                ? Promise.resolve({ ok: false, error: { kind: 'cancelled' } })
                : this.options.liveHistory!(identity, signal)) as RunnerLiveHistoryGateway['liveHistory'],
          }
        : {}),
      ...(this.options.liveMetrics
        ? {
            liveMetrics: ((identity, signal) =>
              this.closed
                ? Promise.resolve({ ok: false, error: { kind: 'cancelled' } })
                : this.options.liveMetrics!(identity, signal)) as RunnerLiveMetricGateway['liveMetrics'],
          }
        : {}),
      ...(this.outputReadView ? { publishedBytes: this.outputReadView } : {}),
      cleanupState: () => this.cleanupState(),
      state: () => this.state(),
      close: () => this.close(),
    });
  }
  private publishCapacity(observation: RuntimeObservation | null): ReturnType<RuntimePublisher> {
    if (observation !== null && (this.deliveryFailed || this.outputFailure || this.producerFailure || this.closed))
      return Promise.resolve(false);
    return this.publish(observation);
  }
  private failProducer(reason: RuntimeFailureReason): undefined {
    this.producerFailure ??= reason;
    // Do not await delivery from its producer: its failure callback may drain us.
    void this.stopDelivery();
    void this.stopOutputs();
    return undefined;
  }
  private stopDelivery(): Promise<PromiseSettledResult<void>[]> {
    if (!this.closeDelivery) return Promise.resolve([]);
    this.deliveryDrain ??= Promise.allSettled([stop(this.closeDelivery)]);
    return this.deliveryDrain;
  }
  private stopOutputs(): Promise<PromiseSettledResult<void>[]> {
    if (!this.closeOutputs) return Promise.resolve([]);
    this.outputDrain ??= Promise.allSettled([stop(this.closeOutputs)]);
    return this.outputDrain;
  }
  private failDelivery(error: unknown): Promise<void> {
    // Fence before awaiting anything: an issued publication must drain before null.
    if (!this.deliveryFailed) this.deliveryCodes = failureCodes(error);
    this.deliveryFailed = true;
    void this.stopOutputs();
    this.revocation ??= this.revokeAfterDrain();
    return this.revocation;
  }
  private failOutputs(error: unknown): Promise<void> {
    this.outputFailure ??= { error };
    // Callbacks only await capacity: awaiting either peer can form a cycle.
    void this.stopDelivery();
    this.revocation ??= this.revokeAfterDrain();
    return this.revocation;
  }
  private async revokeAfterDrain(): Promise<void> {
    const stopped = await Promise.allSettled([Promise.resolve().then(() => this.poller?.close())]);
    const revoked = await Promise.allSettled([
      Promise.resolve().then(async () => {
        if ((await this.publish(null)) !== true) throw new Error('Runtime revocation refused');
      }),
    ]);
    throwCloseFailures([...stopped, ...revoked]);
  }
  state(): RuntimePollerState {
    const state = this.poller?.state() ?? {
      status: 'unknown' as const,
      sampling: false,
      reason: 'unavailable' as const,
    };
    if (this.closed) return Object.freeze({ status: 'closed', sampling: state.sampling, reason: state.reason });
    if (this.producerFailure) return Object.freeze({ ...state, status: 'failed', reason: this.producerFailure });
    const codes = this.outputFailure ? failureCodes(this.outputFailure.error) : this.deliveryCodes;
    if (this.outputFailure) return Object.freeze({ ...state, status: 'failed', reason: 'output_failure', codes });
    if (this.deliveryFailed) return Object.freeze({ ...state, status: 'failed', reason: 'dispatch_failure', codes });
    return state;
  }
  cleanupState(): RetentionDriverState {
    if (!this.outputState) return 'disabled';
    if (this.outputsStopped()) return 'stopped';
    try {
      const status = this.outputState().status;
      return status === 'running' ? 'running' : ['failed', 'closed'].includes(status) ? 'stopped' : 'unknown';
    } catch {
      return 'unknown';
    }
  }
  private outputsStopped(): boolean {
    return !!(this.closed || this.outputFailure || this.producerFailure || this.deliveryFailed || this.outputDrain);
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    // Fence every loop synchronously; shared I/O remains owned through all drains.
    const delivery = this.stopDelivery();
    const output = this.stopOutputs();
    const poller = Promise.allSettled([stop(() => (this.poller ? this.poller.close() : this.closeSource()))]);
    this.closing = Promise.resolve().then(async () => {
      const [delivered, sampled, outputs] = await Promise.all([delivery, poller, output]);
      const revoked = await Promise.allSettled([this.revocation]);
      const connection = await Promise.allSettled([Promise.resolve().then(this.closeGateway)]);
      const failure: PromiseSettledResult<unknown>[] = this.outputFailure
        ? [{ status: 'rejected', reason: this.outputFailure.error }]
        : [];
      throwCloseFailures([...failure, ...delivered, ...sampled, ...outputs, ...revoked, ...connection]);
    });
    return this.closing;
  }
}

/** Once called, this factory owns source/gateway even when startup fails. */
export async function openAgentOwners(options: OwnerOptions): Promise<AgentRuntime> {
  const source = options.source;
  const gateway = options.gateway;
  const metadata = options.metadata;
  const openOutputs = options.openOutputs;
  const liveMetrics = options.liveMetrics;
  const liveHistory = options.liveHistory;
  const closeSource = source.close.bind(source);
  const closeGateway = gateway.close.bind(gateway);
  let owner: AgentOwners | undefined;
  try {
    const capturedSource = { sample: source.sample.bind(source), close: closeSource };
    const capturedMetadata = captureDeliveryMetadata(metadata);
    owner = new AgentOwners({
      source: capturedSource,
      gateway: captureGateway(gateway),
      metadata: capturedMetadata,
      ...(openOutputs ? { openOutputs } : {}),
      ...(liveMetrics ? { liveMetrics } : {}),
      ...(liveHistory ? { liveHistory } : {}),
    });
    await owner.start();
    return owner.handle();
  } catch (error) {
    let results: PromiseSettledResult<unknown>[];
    if (owner) {
      const current = owner;
      results = await Promise.allSettled([stop(() => current.close())]);
    } else {
      const sourceResult = await Promise.allSettled([stop(closeSource)]);
      const gatewayResult = await Promise.allSettled([stop(closeGateway)]);
      results = [...sourceResult, ...gatewayResult];
    }
    throwCloseFailures([{ status: 'rejected', reason: error }, ...results]);
    throw error;
  }
}
