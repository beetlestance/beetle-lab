import type { KubernetesSettings } from '../../engine-provider/kubernetes-settings.js';
import { failure } from '../../engine-provider/types.js';
import type { Failure, FailureReason, Operation } from '../../engine-provider/types.js';
import type { KubeApi, KubeReply } from './api.js';
import type { Job, Pod } from './observe.js';
import { RUN_LABEL } from './request.js';

/** The operation's own signal and its deadline (a `performance.now()` instant) as one abort signal. */
export function signalFor(operation: Operation): AbortSignal {
  const remaining = Math.max(1, Math.ceil(operation.deadline - performance.now()));
  const timeout = AbortSignal.timeout(remaining);
  return operation.signal ? AbortSignal.any([operation.signal, timeout]) : timeout;
}
/** How a thrown transport error reads: silence decided nothing. */
export function classifyError(error: unknown): FailureReason {
  const name = (error as { name?: string }).name;
  return name === 'AbortError' || name === 'TimeoutError' ? 'deadline' : 'unavailable';
}
/** How an HTTP answer reads: a 4xx answer decided nothing started; 429 and 5xx decided nothing. */
export function classifyStatus(status: number): { reason: FailureReason; answered: boolean } {
  if (status === 429 || status >= 500 || status < 400) return { reason: 'unavailable', answered: false };
  return { reason: status === 401 || status === 403 ? 'unavailable' : 'invalid_input', answered: true };
}
const ok = (reply: KubeReply): boolean => reply.status >= 200 && reply.status < 300;
const items = <T>(reply: KubeReply): T[] => ((reply.body as { items?: T[] }).items ?? []) as T[];
export const isFailure = (value: unknown): value is Failure =>
  typeof value === 'object' && value !== null && 'ok' in value && (value as Failure).ok === false;
const fail = (reply: KubeReply): Failure => failure(classifyStatus(reply.status).reason);

/** The pods of one run, oldest first: the first is the original engine, any later one is a replacement. */
export async function podsOf(
  api: KubeApi,
  settings: KubernetesSettings,
  name: string,
  signal: AbortSignal,
): Promise<readonly Pod[] | Failure> {
  try {
    const reply = await api.listPods(settings.namespace, `${RUN_LABEL}=${name}`, signal);
    if (!ok(reply)) return fail(reply);
    return items<Pod>(reply).sort((a, b) =>
      (a.metadata?.creationTimestamp ?? '').localeCompare(b.metadata?.creationTimestamp ?? ''),
    );
  } catch (error) {
    return failure(classifyError(error));
  }
}
export type Found =
  { readonly kind: 'job'; readonly job: Job } | { readonly kind: 'none' } | (Failure & { kind: 'failed' });

export async function jobOf(
  api: KubeApi,
  settings: KubernetesSettings,
  name: string,
  signal: AbortSignal,
): Promise<Found> {
  try {
    const reply = await api.getJob(settings.namespace, name, signal);
    if (reply.status === 404) return { kind: 'none' };
    return ok(reply) ? { kind: 'job', job: reply.body as Job } : { kind: 'failed', ...fail(reply) };
  } catch (error) {
    return { kind: 'failed', ...failure(classifyError(error)) };
  }
}
/** The Jobs one selector matches, for retirement. */
export async function jobsBy(
  api: KubeApi,
  settings: KubernetesSettings,
  selector: string,
  signal: AbortSignal,
): Promise<readonly string[] | Failure> {
  try {
    const reply = await api.listJobs(settings.namespace, selector, signal);
    if (!ok(reply)) return fail(reply);
    return items<{ metadata?: { name?: string } }>(reply).flatMap((job) =>
      job.metadata?.name ? [job.metadata.name] : [],
    );
  } catch (error) {
    return failure(classifyError(error));
  }
}
/** A delete is done when the object is gone or was never there; any other answer or silence is not. */
export async function remove(call: () => Promise<KubeReply>): Promise<FailureReason | undefined> {
  try {
    const reply = await call();
    return ok(reply) || reply.status === 404 ? undefined : classifyStatus(reply.status).reason;
  } catch (error) {
    return classifyError(error);
  }
}
export { ok };
