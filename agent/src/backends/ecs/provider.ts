import type { Tag } from '@aws-sdk/client-ecs';
import type { EcsSettings } from '../../engine-provider/ecs-settings.js';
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
import { runtimeIdOf } from '../../engine-provider/runtime-id.js';
import { isRuntimePlan } from '../docker/prepare.js';
import type { RuntimePlan } from '../docker/prepare.js';
import type { EcsApi } from './api.js';
import { statusOf } from './observe.js';
import { runTaskInput, sizeOfPlan, taskTags } from './request.js';
import { ENGINE_LINK_LOST_EXIT } from '@beetle/contracts/engine-link';
import { classify, describeOne, findByAttempt, findByName, isFailure, pick, signalFor } from './tasks.js';

/** A fresh task can be absent from DescribeTasks for a moment; a MISSING within this window is not a loss. */
const CONSISTENCY_WINDOW_MS = 300_000;
interface Entry {
  arn?: string;
  dispatchedAt?: number;
  /** RunTask was refused or could not place the task: the engine will never exist. */
  failed?: boolean;
  startClaimed?: boolean;
}
const known = <T>(value: T): MutationResult<T> => ({ outcome: 'known', value });
const unknown = (reason: FailureReason): MutationResult<never> => ({ outcome: 'unknown', reason });
const rejected = (reason: FailureReason): MutationResult<never> => ({ outcome: 'rejected', reason });

/** One agent's view of its ECS tasks. Lanes are per run name; durable claims belong to the supervisor. */
export class EcsBackend {
  private readonly entries = new Map<string, Entry>();
  private readonly lanes = new Map<string, Promise<unknown>>();
  constructor(
    private readonly api: EcsApi,
    private readonly settings: EcsSettings,
  ) {}

  private entry(name: string): Entry {
    let value = this.entries.get(name);
    if (!value) this.entries.set(name, (value = {}));
    return value;
  }
  /** One mutation per run at a time, so two ticks can never both call RunTask. */
  private lane<T>(name: string, work: () => Promise<T>): Promise<T> {
    const result = (this.lanes.get(name) ?? Promise.resolve()).then(work, work);
    const tail = result.catch(() => undefined);
    this.lanes.set(name, tail);
    void tail.then(() => {
      if (this.lanes.get(name) === tail) this.lanes.delete(name);
    });
    return result;
  }
  private async observe(plan: RuntimePlan, signal: AbortSignal): Promise<Observation> {
    const entry = this.entry(plan.name);
    const created: EngineStatus = { id: runtimeIdOf(plan.name), state: 'created', exitCode: null, oomKilled: false };
    if (entry.arn) {
      const found = await describeOne(this.api, this.settings, entry.arn, signal);
      if (found.kind === 'task') return statusOf(found.task, runtimeIdOf(plan.name), this.settings.container);
      if (found.kind === 'failed') return { state: 'unknown', reason: found.reason };
      const recent = Date.now() - (entry.dispatchedAt ?? 0) < CONSISTENCY_WINDOW_MS;
      return recent ? { ...created, state: 'running' } : { state: 'missing' };
    }
    const tasks = await findByName(this.api, this.settings, plan.name, signal);
    if (isFailure(tasks)) return { state: 'unknown', reason: tasks.reason };
    const task = pick(tasks);
    if (task) {
      if (task.taskArn) entry.arn = task.taskArn;
      entry.startClaimed = true;
      return statusOf(task, runtimeIdOf(plan.name), this.settings.container);
    }
    if (entry.failed)
      return { id: runtimeIdOf(plan.name), state: 'exited', exitCode: ENGINE_LINK_LOST_EXIT, oomKilled: false };
    return created;
  }
  async status(plan: RuntimePlan, operation: Operation): Promise<Observation> {
    if (!isRuntimePlan(plan)) return { state: 'unknown', reason: 'invalid_input' };
    return this.observe(plan, signalFor(operation));
  }
  /** ECS has no created-but-not-started task: create checks the plan can run and that no task exists yet. */
  create(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    const request = runTaskInput(plan, this.settings);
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
    const request = runTaskInput(plan, this.settings);
    if (!request.ok) return rejected(request.reason);
    const signal = signalFor(operation);
    const before = await this.observe(plan, signal);
    if (before.state === 'unknown' || before.state === 'missing') return unknown('unavailable');
    if (before.state !== 'created') return known(before);
    // Set before dispatch; even an uncertain answer must never allow a second RunTask.
    if (entry.startClaimed) return unknown('unavailable');
    entry.startClaimed = true;
    entry.dispatchedAt = Date.now();
    return this.dispatch(plan, entry, request.input, signal);
  }
  private async dispatch(
    plan: RuntimePlan,
    entry: Entry,
    input: Parameters<EcsApi['runTask']>[0],
    signal: AbortSignal,
  ): Promise<MutationResult<EngineStatus>> {
    try {
      const reply = await this.api.runTask(input, signal);
      const task = reply.tasks?.[0];
      if (!task?.taskArn) {
        entry.failed = true;
        return known(await this.failedStatus(plan));
      }
      entry.arn = task.taskArn;
      return known(statusOf(task, runtimeIdOf(plan.name), this.settings.container));
    } catch (error) {
      const { reason, answered } = classify(error);
      if (!answered) return unknown(reason);
      entry.failed = true;
      return known(await this.failedStatus(plan));
    }
  }
  /** A start ECS answered with a refusal: the engine never existed, so it closes as lost. */
  private failedStatus(plan: RuntimePlan): Promise<EngineStatus> {
    return Promise.resolve({
      id: runtimeIdOf(plan.name),
      state: 'exited',
      exitCode: ENGINE_LINK_LOST_EXIT,
      oomKilled: false,
    });
  }
  /** StopTask sends SIGTERM, then SIGKILL after the container's `stopTimeout` (set in the task definition). */
  stop(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    return this.lane(plan.name, async () => {
      const signal = signalFor(operation);
      const view = await this.observe(plan, signal);
      if (!('id' in view)) return unknown('unavailable');
      const arn = this.entry(plan.name).arn;
      if (view.state !== 'running' || !arn) return known(view);
      const stopped = await this.stopTask(arn, signal);
      if (stopped) return unknown(stopped);
      return this.observeKnown(plan, operation);
    });
  }
  private async stopTask(arn: string, signal: AbortSignal): Promise<FailureReason | undefined> {
    try {
      await this.api.stopTask({ cluster: this.settings.cluster, task: arn, reason: 'Stopped by Beetle Lab' }, signal);
      return undefined;
    } catch (error) {
      const { reason, answered } = classify(error);
      // The task ended between the look and the call: the next look reports it.
      return answered ? undefined : reason;
    }
  }
  /** ECS cannot kill faster than the task definition's `stopTimeout`; a kill is the same StopTask. */
  kill(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    return this.stop(plan, operation);
  }
  /** Tasks remove themselves; reap only proves this run's task is no longer active. */
  reap(plan: RuntimePlan, operation: Operation): Promise<MutationResult<'removed'>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    return this.lane(plan.name, async () => {
      const view = await this.observe(plan, signalFor(operation));
      if (view.state === 'unknown') return unknown('unavailable');
      if (view.state === 'running' || view.state === 'created' || view.state === 'restarting')
        return rejected('unsafe_state');
      this.entries.delete(plan.name);
      return known('removed' as const);
    });
  }
  /** Retirement stops anything of the attempt still active, found by its tags rather than a remembered ARN. */
  reapRetired(plan: RuntimePlan, operation: Operation, runtimeId: string): Promise<MutationResult<'removed'>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    if (runtimeId !== runtimeIdOf(plan.name)) return Promise.resolve(rejected('conflict'));
    return this.lane(plan.name, async () => {
      const signal = signalFor(operation);
      const attempt = taskTags(plan).find((tag) => tag.key === 'beetle:attempt');
      const installation = taskTags(plan).find((tag) => tag.key === 'beetle:installation');
      const found = await findByAttempt(this.api, this.settings, tagMap(attempt, installation), signal);
      if (isFailure(found)) return unknown('unavailable');
      for (const task of found) {
        const reason = task.taskArn ? await this.stopTask(task.taskArn, signal) : undefined;
        if (reason) return unknown(reason);
      }
      this.entries.delete(plan.name);
      return known('removed' as const);
    });
  }
}
function tagMap(...tags: (Tag | undefined)[]): Record<string, string> {
  return Object.fromEntries(tags.flatMap((tag) => (tag?.key && tag.value ? [[tag.key, tag.value]] : [])));
}

/** The `ecs` provider: one RunTask per run on the operator's task definition family (decision 061, plan EP3). */
export function ecsProvider(api: EcsApi, settings: EcsSettings, limits: ProviderLimits): EngineProvider<RuntimePlan> {
  const backend = new EcsBackend(api, settings);
  return {
    name: 'ecs',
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
    // ECS gives no cheap per-task reading (CloudWatch metrics bill); the run's resource summary stays unmeasured.
    sampleResources: () => Promise.resolve({ cpuMillis: null, memoryBytes: null, pids: null, reason: 'unsupported' }),
  };
}
