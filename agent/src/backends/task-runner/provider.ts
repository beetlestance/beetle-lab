import { runtimeIdOf } from '../../engine-provider/runtime-id.js';
import type { TaskRunnerSettings } from '../../engine-provider/task-runner-settings.js';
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
import type { RunnerApi, RunnerReply } from './api.js';
import { isActive, lost, running, statusOf, unstartable } from './observe.js';
import type { RunRecord } from './observe.js';
import { ATTEMPT_LABEL, INSTALLATION_LABEL, labelsOf, sizeOfPlan, startRequest } from './request.js';
import { classifyError, isBusy, isFailure, ok, refusedAuth, runOf, runsOf, signalFor } from './tasks.js';
import type { Identity } from './tasks.js';

/** A run just started can be absent from a listing for a moment; "none" this soon after the POST is a delay. */
const CONSISTENCY_WINDOW_MS = 30_000;
const DEFAULT_RETRY_SECONDS = 5;
const MAXIMUM_RETRY_SECONDS = 10;
interface Entry {
  runId?: string;
  dispatchedAt?: number;
  /** The runner answered the start with a final refusal to run (held too long): the engine will never exist. */
  failed?: boolean;
  startClaimed?: boolean;
  /** A stop was issued, so the run's `stopped` reason is Lab's, not somebody else's. */
  stopRequested?: boolean;
  /** The engine's last word, kept so a later look cannot contradict it. */
  last?: EngineStatus;
}
const known = <T>(value: T): MutationResult<T> => ({ outcome: 'known', value });
const unknown = (reason: FailureReason): MutationResult<never> => ({ outcome: 'unknown', reason });
const rejected = (reason: FailureReason): MutationResult<never> => ({ outcome: 'rejected', reason });
const identityOf = (plan: RuntimePlan): Identity => {
  const labels = labelsOf(plan);
  return { installation: labels[INSTALLATION_LABEL], attempt: labels[ATTEMPT_LABEL] };
};
const pause = (milliseconds: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error);
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason as Error);
      },
      { once: true },
    );
  });

/** One agent's view of its runner runs. Lanes are per run name; durable claims belong to the supervisor. */
export class TaskRunnerBackend {
  private readonly entries = new Map<string, Entry>();
  private readonly lanes = new Map<string, Promise<unknown>>();
  constructor(
    private readonly api: RunnerApi,
    private readonly settings: TaskRunnerSettings,
  ) {}

  private entry(name: string): Entry {
    let value = this.entries.get(name);
    if (!value) this.entries.set(name, (value = {}));
    return value;
  }
  /** One mutation per run at a time, so two ticks can never both start the run. */
  private lane<T>(name: string, work: () => Promise<T>): Promise<T> {
    const result = (this.lanes.get(name) ?? Promise.resolve()).then(work, work);
    const tail = result.catch(() => undefined);
    this.lanes.set(name, tail);
    void tail.then(() => {
      if (this.lanes.get(name) === tail) this.lanes.delete(name);
    });
    return result;
  }
  private remember(entry: Entry, status: EngineStatus): EngineStatus {
    if (status.state === 'exited') entry.last = status;
    return status;
  }
  private async observe(plan: RuntimePlan, signal: AbortSignal): Promise<Observation> {
    const entry = this.entry(plan.name);
    // An engine that has ended does not run again: what was seen is the answer from then on.
    if (entry.last) return entry.last;
    const id = runtimeIdOf(plan.name);
    if (!entry.runId) {
      const found = await runsOf(this.api, identityOf(plan), undefined, signal);
      if (isFailure(found)) return { state: 'unknown', reason: found.reason };
      if (found[0]?.id) entry.runId = found[0].id;
      else return this.unplaced(entry, id);
    }
    const found = await runOf(this.api, entry.runId, signal);
    if (found.kind === 'failed') return { state: 'unknown', reason: found.reason };
    // The runner keeps a record for days, so one that was seen and is now gone is a vanished run.
    if (found.kind === 'none') return this.remember(entry, lost(id));
    return this.remember(entry, statusOf(found.run, id, entry.stopRequested === true));
  }
  /** No run of this attempt exists: nothing started, the start is still arriving, or it was refused. */
  private unplaced(entry: Entry, id: string): Observation {
    if (entry.failed) return this.remember(entry, lost(id));
    if (entry.dispatchedAt === undefined) return { id, state: 'created', exitCode: null, oomKilled: false };
    return Date.now() - entry.dispatchedAt < CONSISTENCY_WINDOW_MS ? running(id) : this.remember(entry, lost(id));
  }
  async status(plan: RuntimePlan, operation: Operation): Promise<Observation> {
    if (!isRuntimePlan(plan)) return { state: 'unknown', reason: 'invalid_input' };
    return this.observe(plan, signalFor(operation));
  }
  /**
   * The runner refused Lab's authorization before anything was started: no engine exists and none will, so the
   * run fails at once instead of waiting out the unknown-status rule. Only for a run this process never dispatched.
   */
  private unauthorized(plan: RuntimePlan, status?: number): MutationResult<EngineStatus> {
    process.stderr.write(
      `${JSON.stringify({ component: 'agent', event: 'engine_start_refused', provider: 'task-runner', status })}\n`,
    );
    const entry = this.entry(plan.name);
    entry.failed = true;
    return known(this.remember(entry, unstartable(runtimeIdOf(plan.name))));
  }
  /** A run cannot be made without starting, so create checks the plan can run and that no run exists yet. */
  create(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    const request = startRequest(plan);
    if (!request.ok) return Promise.resolve(rejected(request.reason));
    return this.lane(plan.name, async () => {
      const view = await this.observe(plan, signalFor(operation));
      // A refused listing leaves the engine as not yet made; `start` then says why.
      if ('reason' in view && view.reason === 'rejected')
        return known({ id: runtimeIdOf(plan.name), state: 'created', exitCode: null, oomKilled: false });
      return 'id' in view ? known(view) : unknown(view.state === 'unknown' ? view.reason : 'unsafe_state');
    });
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
    const request = startRequest(plan);
    if (!request.ok) return rejected(request.reason);
    const signal = signalFor(operation);
    const before = await this.observe(plan, signal);
    if ('reason' in before && before.reason === 'rejected' && entry.dispatchedAt === undefined)
      return this.unauthorized(plan);
    if (before.state === 'unknown' || before.state === 'missing') return unknown('unavailable');
    if (before.state !== 'created') return known(before);
    // Set before dispatch; even an uncertain answer must never allow a second start.
    if (entry.startClaimed) return unknown('unavailable');
    entry.startClaimed = true;
    entry.dispatchedAt = Date.now();
    return this.dispatch(plan, entry, request, signal);
  }
  /**
   * POST with the attempt id as the idempotency key. A 429 or 503 means the runner is full: the same request is
   * asked again after `Retry-After`, for at most `holdSeconds`, so a run waits its turn instead of failing.
   */
  private async dispatch(
    plan: RuntimePlan,
    entry: Entry,
    request: { key: string; body: object },
    signal: AbortSignal,
  ): Promise<MutationResult<EngineStatus>> {
    const give = Date.now() + this.settings.holdSeconds * 1000;
    try {
      for (;;) {
        const reply = await this.api.start(request.body, request.key, signal);
        if (!isBusy(reply)) return this.answered(plan, entry, reply);
        const wait = Math.min(reply.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS, MAXIMUM_RETRY_SECONDS) * 1000;
        if (Date.now() + Math.max(wait, 1000) >= give) break;
        await pause(Math.max(wait, 1000), signal);
      }
    } catch (error) {
      return unknown(classifyError(error));
    }
    // Held for the whole window: the supervisor launches once, so the run closes lost rather than hanging.
    entry.failed = true;
    return known(this.remember(entry, lost(runtimeIdOf(plan.name))));
  }
  private answered(plan: RuntimePlan, entry: Entry, reply: RunnerReply): MutationResult<EngineStatus> {
    const id = runtimeIdOf(plan.name);
    if (ok(reply)) {
      const run = reply.body as RunRecord;
      if (run.id) entry.runId = run.id;
      return known(this.remember(entry, statusOf(run, id, false)));
    }
    if (refusedAuth(reply.status)) return this.unauthorized(plan, reply.status);
    // A final refusal decided nothing started and never will (422: the task does not allow this plan; 409: a key or
    // revision clash; 400 or 404: a name the runner does not know): the engine never exists, so the run closes lost,
    // as when `kubernetes` or `ecs` are refused. A refused start left `rejected` would hang the run in finalizing.
    if (reply.status >= 400 && reply.status < 500) {
      entry.failed = true;
      return known(this.remember(entry, lost(id)));
    }
    return unknown('unavailable');
  }
  /** The runner sends SIGTERM, then SIGKILL after the task's `stop_grace_secs`. */
  stop(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    return this.lane(plan.name, async () => {
      const signal = signalFor(operation);
      const view = await this.observe(plan, signal);
      if (!('id' in view)) return unknown('unavailable');
      const entry = this.entry(plan.name);
      if (view.state !== 'running' || !entry.runId) return known(view);
      entry.stopRequested = true;
      const reason = await this.stopRun(entry.runId, signal);
      return reason ? unknown(reason) : this.observeKnown(plan, operation);
    });
  }
  private async stopRun(id: string, signal: AbortSignal): Promise<FailureReason | undefined> {
    try {
      const reply = await this.api.stop(id, signal);
      // Accepted, already final, or gone: the next look says which.
      return ok(reply) || reply.status === 404 ? undefined : 'unavailable';
    } catch (error) {
      return classifyError(error);
    }
  }
  /** The contract has no faster stop than the task's own grace; a kill is the same call. */
  kill(plan: RuntimePlan, operation: Operation): Promise<MutationResult<EngineStatus>> {
    return this.stop(plan, operation);
  }
  /** Runs remove their own containers; reap only proves this run is no longer active. */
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
  /** Retirement stops anything of the attempt still active, found by its labels rather than a remembered id. */
  reapRetired(plan: RuntimePlan, operation: Operation, runtimeId: string): Promise<MutationResult<'removed'>> {
    if (!isRuntimePlan(plan)) return Promise.resolve(rejected('invalid_input'));
    if (runtimeId !== runtimeIdOf(plan.name)) return Promise.resolve(rejected('conflict'));
    return this.lane(plan.name, async () => {
      const signal = signalFor(operation);
      for (const state of ['running', 'pending']) {
        const found = await runsOf(this.api, identityOf(plan), state, signal);
        if (isFailure(found)) return unknown('unavailable');
        for (const run of found.filter(isActive)) {
          const reason = await this.stopRun(run.id!, signal);
          if (reason) return unknown(reason);
        }
      }
      this.entries.delete(plan.name);
      return known('removed' as const);
    });
  }
}

/** The `task-runner` provider: one run per engine on any service that speaks the task runner contract (decision 061). */
export function taskRunnerProvider(
  api: RunnerApi,
  settings: TaskRunnerSettings,
  limits: ProviderLimits,
): EngineProvider<RuntimePlan> {
  const backend = new TaskRunnerBackend(api, settings);
  return {
    name: 'task-runner',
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
    // The contract carries no resource readings; the run's resource summary stays unmeasured.
    sampleResources: () => Promise.resolve({ cpuMillis: null, memoryBytes: null, pids: null, reason: 'unsupported' }),
  };
}
