import type { Task } from '@aws-sdk/client-ecs';
import type { EcsSettings } from '../../engine-provider/ecs-settings.js';
import type { FailureReason, Operation } from '../../engine-provider/types.js';
import { failure } from '../../engine-provider/types.js';
import type { Failure } from '../../engine-provider/types.js';
import type { EcsApi } from './api.js';
import { active, belongsTo } from './observe.js';

/** The operation's own signal and its deadline (a `performance.now()` instant) as one abort signal. */
export function signalFor(operation: Operation): AbortSignal {
  const remaining = Math.max(1, Math.ceil(operation.deadline - performance.now()));
  const timeout = AbortSignal.timeout(remaining);
  return operation.signal ? AbortSignal.any([operation.signal, timeout]) : timeout;
}
/** How a thrown SDK error reads: a 4xx answer decided nothing started; silence or a 5xx decided nothing. */
export function classify(error: unknown): { reason: FailureReason; answered: boolean } {
  const value = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  const status = value.$metadata?.httpStatusCode ?? 0;
  if (value.name === 'AbortError' || value.name === 'TimeoutError') return { reason: 'deadline', answered: false };
  if (status === 429) return { reason: 'unavailable', answered: false };
  if (status >= 400 && status < 500)
    return { reason: status === 403 ? 'unavailable' : 'invalid_input', answered: true };
  return { reason: 'unavailable', answered: false };
}
export type Found =
  | { readonly kind: 'task'; readonly task: Task }
  | { readonly kind: 'none' }
  | { readonly kind: 'missing' }
  | (Failure & { readonly kind: 'failed' });

/** A task by its ARN; DescribeTasks reports a task it no longer keeps as a MISSING failure. */
export async function describeOne(
  api: EcsApi,
  settings: EcsSettings,
  arn: string,
  signal: AbortSignal,
): Promise<Found> {
  try {
    const reply = await api.describeTasks({ cluster: settings.cluster, tasks: [arn], include: ['TAGS'] }, signal);
    const task = reply.tasks?.[0];
    if (task) return { kind: 'task', task };
    return reply.failures?.some((item) => item.reason === 'MISSING') ? { kind: 'missing' } : { kind: 'none' };
  } catch (error) {
    return { kind: 'failed', ...failure(classify(error).reason) };
  }
}
/** The tasks one run name started, in any state ECS still keeps: ListTasks twice (running, stopped), then DescribeTasks. */
export async function findByName(
  api: EcsApi,
  settings: EcsSettings,
  name: string,
  signal: AbortSignal,
): Promise<readonly Task[] | Failure> {
  try {
    const arns: string[] = [];
    for (const desiredStatus of ['RUNNING', 'STOPPED'] as const) {
      const listed = await api.listTasks({ cluster: settings.cluster, startedBy: name, desiredStatus }, signal);
      arns.push(...(listed.taskArns ?? []));
    }
    if (arns.length === 0) return [];
    const reply = await api.describeTasks({ cluster: settings.cluster, tasks: arns, include: ['TAGS'] }, signal);
    return (reply.tasks ?? []).filter((task) => belongsTo(task, name));
  } catch (error) {
    return failure(classify(error).reason);
  }
}
/** Every active task of one attempt, by tag, whatever generation started it (retirement and reap). */
export async function findByAttempt(
  api: EcsApi,
  settings: EcsSettings,
  tags: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<readonly Task[] | Failure> {
  try {
    const listed = await api.listTasks(
      { cluster: settings.cluster, family: settings.family, desiredStatus: 'RUNNING' },
      signal,
    );
    const arns = listed.taskArns ?? [];
    if (arns.length === 0) return [];
    const reply = await api.describeTasks({ cluster: settings.cluster, tasks: arns, include: ['TAGS'] }, signal);
    return (reply.tasks ?? []).filter(
      (task) =>
        active(task) &&
        Object.entries(tags).every(([key, value]) => task.tags?.some((tag) => tag.key === key && tag.value === value)),
    );
  } catch (error) {
    return failure(classify(error).reason);
  }
}
/** The one task of a run: an active one if several exist, else the newest. */
export function pick(tasks: readonly Task[]): Task | undefined {
  return tasks.find(active) ?? tasks[0];
}
export function isFailure(value: unknown): value is Failure {
  return typeof value === 'object' && value !== null && 'ok' in value && (value as Failure).ok === false;
}
