import type { KubernetesSettings } from '../../engine-provider/kubernetes-settings.js';
import type {
  EngineProvider,
  EngineStatus,
  FailureReason,
  MutationResult,
  Observation,
  Operation,
  ProviderLimits,
  RunSize,
} from '../../engine-provider/types.js';
import { isRuntimePlan } from '../docker/prepare.js';
import type { RuntimePlan } from '../docker/prepare.js';
import { runtimeIdOf } from '../../engine-provider/runtime-id.js';
import type { KubeApi } from './api.js';
import { statusOf, statusOfJob, lost, running } from './observe.js';
import { jobFor, jobName, labelsOf, sizeOfPlan } from './request.js';
import { classifyError, classifyStatus, isFailure, jobOf, jobsBy, ok, podsOf, remove, signalFor } from './tasks.js';

/** The Job is created and then the pod appears; a missing Job this soon after the create is a delay, not a loss. */
const CONSISTENCY_WINDOW_MS = 30_000;
/**
 * The supervisor closes a reporting engine `runtime_lost` once its status has stayed unknown this long (token life
 * plus 30 s, `UNKNOWN_LOST_AFTER_MS`). If the cluster answers again after that, the engine is stopped so the
 * closure is true.
 */
const BLIND_LOST_AFTER_MS = 90_000;
interface Entry {
  dispatchedAt?: number;
  /** The API server refused the Job: the engine will never exist. */
  failed?: boolean;
  startClaimed?: boolean;
  /** A stop or kill was issued, so the pod's deletion is Lab's, not the platform's. */
  stopRequested?: boolean;
  /** The engine's pod existed at some point. */
  podSeen?: boolean;
  /** The engine's last word, kept because the Job and pod are gone soon after. */
  last?: EngineStatus;
  fenced?: boolean;
  /** Since when every look at the cluster has failed. */
  blindSince?: number;
}
const known = <T>(value: T): MutationResult<T> => ({ outcome: 'known', value });
const unknown = (reason: FailureReason): MutationResult<never> => ({ outcome: 'unknown', reason });
const rejected = (reason: FailureReason): MutationResult<never> => ({ outcome: 'rejected', reason });

/** One agent's view of its Jobs. Lanes are per run name; durable claims belong to the supervisor. */
export class KubernetesBackend {
  private readonly entries = new Map<string, Entry>();
  private readonly lanes = new Map<string, Promise<unknown>>();
  constructor(
    private readonly api: KubeApi,
    private readonly settings: KubernetesSettings,
  ) {}

  private entry(name: string): Entry {
    let value = this.entries.get(name);
    if (!value) this.entries.set(name, (value = {}));
    return value;
  }
  /** One mutation per run at a time, so two ticks can never both create the Job. */
  private lane<T>(name: string, work: () => Promise<T>): Promise<T> {
    const result = (this.lanes.get(name) ?? Promise.resolve()).then(work, work);
    const tail = result.catch(() => undefined);
    this.lanes.set(name, tail);
    void tail.then(() => {
      if (this.lanes.get(name) === tail) this.lanes.delete(name);
    });
    return result;
  }
  /** Remembers a closing status so it survives the Job and pod being removed. */
  private remember(entry: Entry, status: EngineStatus): EngineStatus {
    if (status.state === 'exited') entry.last = status;
    return status;
  }
  private async observe(plan: RuntimePlan, signal: AbortSignal): Promise<Observation> {
    const entry = this.entry(plan.name);
    // An engine that has ended does not run again: what was seen is the answer from then on.
    if (entry.last) return entry.last;
    const view = await this.look(plan, entry, signal);
    if (view.state === 'unknown') {
      entry.blindSince ??= Date.now();
      return view;
    }
    const since = entry.blindSince;
    delete entry.blindSince;
    if (since === undefined || Date.now() - since < BLIND_LOST_AFTER_MS || !('id' in view) || view.state === 'exited')
      return view;
    entry.stopRequested = true;
    const reason = await this.delete(plan, true, signal);
    return reason ? { state: 'unknown', reason } : this.remember(entry, lost(runtimeIdOf(plan.name)));
  }
  private async look(plan: RuntimePlan, entry: Entry, signal: AbortSignal): Promise<Observation> {
    const name = jobName(plan);
    const pods = await podsOf(this.api, this.settings, name, signal);
    if (isFailure(pods)) return { state: 'unknown', reason: pods.reason };
    const pod = pods[0];
    if (pod) {
      entry.podSeen = true;
      const status = statusOf(
        pod,
        runtimeIdOf(plan.name),
        this.settings.container,
        entry.stopRequested === true,
        Date.now(),
      );
      return this.remember(entry, status);
    }
    return this.observeJob(plan, entry, signal);
  }
  /** No pod: the Job says whether one is still coming, the run ended, or nothing is left. */
  private async observeJob(plan: RuntimePlan, entry: Entry, signal: AbortSignal): Promise<Observation> {
    const found = await jobOf(this.api, this.settings, jobName(plan), signal);
    if (found.kind === 'failed') return { state: 'unknown', reason: found.reason };
    if (found.kind === 'none') return this.gone(plan, entry);
    // Once seen, a pod that is gone while the Job still wants one is a lost engine; a replacement must never start.
    if (entry.podSeen && !found.job.spec?.suspend && !entry.last) return this.fence(plan, entry, signal);
    return this.remember(entry, statusOfJob(found.job, runtimeIdOf(plan.name), Date.now()));
  }
  private async fence(plan: RuntimePlan, entry: Entry, signal: AbortSignal): Promise<Observation> {
    if (!entry.fenced) {
      const reason = await remove(() => this.api.suspendJob(this.settings.namespace, jobName(plan), signal));
      if (reason) return { state: 'unknown', reason };
      entry.fenced = true;
    }
    return this.remember(entry, lost(runtimeIdOf(plan.name)));
  }
  /** No Job at all: what this agent last saw decides, else the run never started or was forgotten. */
  private gone(plan: RuntimePlan, entry: Entry): Observation {
    if (entry.stopRequested || entry.podSeen || entry.failed) return this.remember(entry, lost(runtimeIdOf(plan.name)));
    const recent = Date.now() - (entry.dispatchedAt ?? 0) < CONSISTENCY_WINDOW_MS;
    if (entry.dispatchedAt !== undefined) return recent ? running(runtimeIdOf(plan.name)) : { state: 'missing' };
    return { id: runtimeIdOf(plan.name), state: 'created', exitCode: null, oomKilled: false };
  }
  async status(plan: RuntimePlan, operation: Operation): Promise<Observation> {
    if (!isRuntimePlan(plan)) return { state: 'unknown', reason: 'invalid_input' };
    return this.observe(plan, signalFor(operation));
  }
  /** A Job cannot be made without running, so create checks the plan can run and that no Job exists yet. */
  create(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    const request = jobFor(plan, this.settings);
    if (!request.ok) return Promise.resolve(rejected(request.reason));
    return this.lane(plan.name, () => this.observeKnown(plan, operation));
  }
  private async observeKnown(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    const view = await this.observe(plan, signalFor(operation));
    if ('id' in view) return known(view);
    return unknown(view.state === 'unknown' ? view.reason : 'unsafe_state');
  }
  start(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    return this.lane(plan.name, () => this.startOnce(plan, operation));
  }
  private async startOnce(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    const entry = this.entry(plan.name);
    const request = jobFor(plan, this.settings);
    if (!request.ok) return rejected(request.reason);
    const signal = signalFor(operation);
    const before = await this.observe(plan, signal);
    if (before.state === 'unknown' || before.state === 'missing') return unknown('unavailable');
    if (before.state !== 'created') return known(before);
    // Set before dispatch; even an uncertain answer must never allow a second create.
    if (entry.startClaimed) return unknown('unavailable');
    entry.startClaimed = true;
    entry.dispatchedAt = Date.now();
    return this.dispatch(plan, entry, request.job, signal);
  }
  private async dispatch(
    plan: RuntimePlan,
    entry: Entry,
    job: object,
    signal: AbortSignal,
  ): Promise<MutationResult<EngineStatus>> {
    try {
      const reply = await this.api.createJob(this.settings.namespace, job, signal);
      // 409: this run's Job already exists (a replayed start); the same name means the same run.
      if (ok(reply) || reply.status === 409) return known(running(runtimeIdOf(plan.name)));
      const { reason, answered } = classifyStatus(reply.status);
      if (!answered) return unknown(reason);
      entry.failed = true;
      return known(lost(runtimeIdOf(plan.name)));
    } catch (error) {
      return unknown(classifyError(error));
    }
  }
  /** Deleting the Job removes its pod with the pod's own grace: SIGTERM, then SIGKILL after 10 s. */
  stop(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    return this.end(plan, operation, false);
  }
  /** The same, but each pod is deleted with no grace period, so the engine is killed at once. */
  kill(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    return this.end(plan, operation, true);
  }
  private end(plan: RuntimePlan, operation: Operation, immediately: boolean): Promise<MutationResult<EngineStatus>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    return this.lane(plan.name, async () => {
      const signal = signalFor(operation);
      const view = await this.observe(plan, signal);
      if (!('id' in view)) return unknown('unavailable');
      if (view.state !== 'running') return known(view);
      this.entry(plan.name).stopRequested = true;
      const reason = await this.delete(plan, immediately, signal);
      return reason ? unknown(reason) : this.observeKnown(plan, operation);
    });
  }
  private async delete(
    plan: RuntimePlan,
    immediately: boolean,
    signal: AbortSignal,
  ): Promise<FailureReason | undefined> {
    const { namespace } = this.settings;
    if (immediately) {
      const pods = await podsOf(this.api, this.settings, jobName(plan), signal);
      if (isFailure(pods)) return pods.reason;
      for (const pod of pods) {
        const reason = pod.metadata?.name
          ? await remove(() => this.api.killPod(namespace, pod.metadata!.name!, signal))
          : undefined;
        if (reason) return reason;
      }
    }
    return remove(() => this.api.deleteJob(namespace, jobName(plan), signal));
  }
  /** The Job and pod outlive the run until reaped (or until `ttlSecondsAfterFinished`); reap removes them. */
  reap(plan: RuntimePlan, operation: Operation): Promise<MutationResult<'removed'>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    return this.lane(plan.name, async () => {
      const signal = signalFor(operation);
      const view = await this.observe(plan, signal);
      if (view.state === 'unknown') return unknown('unavailable');
      if (view.state === 'running' || view.state === 'created' || view.state === 'restarting')
        return rejected('unsafe_state');
      const reason = await remove(() => this.api.deleteJob(this.settings.namespace, jobName(plan), signal));
      if (reason) return unknown(reason);
      this.entries.delete(plan.name);
      return known('removed' as const);
    });
  }
  /** Retirement removes anything of the attempt, found by its labels rather than a remembered name. */
  reapRetired(plan: RuntimePlan, operation: Operation, runtimeId: string): Promise<MutationResult<'removed'>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    if (runtimeId !== runtimeIdOf(plan.name)) return Promise.resolve(rejected('conflict'));
    return this.lane(plan.name, async () => {
      const signal = signalFor(operation);
      const labels = labelsOf(plan);
      const selector = ['beetle.dev/installation', 'beetle.dev/attempt']
        .map((key) => `${key}=${labels[key]}`)
        .join(',');
      const names = await jobsBy(this.api, this.settings, selector, signal);
      if (isFailure(names)) return unknown('unavailable');
      for (const name of names) {
        const reason = await remove(() => this.api.deleteJob(this.settings.namespace, name, signal));
        if (reason) return unknown(reason);
      }
      this.entries.delete(plan.name);
      return known('removed' as const);
    });
  }
}

/** The `kubernetes` provider: one Job per run in one namespace (decision 061, plan EP4). */
export function kubernetesProvider(
  api: KubeApi,
  settings: KubernetesSettings,
  limits: ProviderLimits,
): EngineProvider<RuntimePlan> {
  const backend = new KubernetesBackend(api, settings);
  return {
    name: 'kubernetes',
    limits,
    identify: (plan) => plan.name,
    sizeOf: (plan): RunSize | undefined => (isRuntimePlan(plan) ? sizeOfPlan(plan) : undefined),
    create: (plan, operation) => backend.create(plan, operation),
    start: (plan, operation) => backend.start(plan, operation),
    status: (plan, operation) => backend.status(plan, operation),
    stop: (plan, operation) => backend.stop(plan, operation),
    kill: (plan, operation) => backend.kill(plan, operation),
    reap: (plan, operation) => backend.reap(plan, operation),
    reapRetired: (plan, operation, binding) => backend.reapRetired(plan, operation, binding.runtimeId),
    // The metrics API is an optional add-on; the run's resource summary stays unmeasured.
    sampleResources: () => Promise.resolve({ cpuMillis: null, memoryBytes: null, pids: null, reason: 'unsupported' }),
  };
}
