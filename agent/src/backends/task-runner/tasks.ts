import { failure } from '../../engine-provider/types.js';
import type { Failure, FailureReason, Operation } from '../../engine-provider/types.js';
import type { RunnerApi, RunnerReply } from './api.js';
import { ATTEMPT_LABEL, INSTALLATION_LABEL } from './request.js';
import type { RunRecord } from './observe.js';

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
export const ok = (reply: RunnerReply): boolean => reply.status >= 200 && reply.status < 300;
export const isFailure = (value: unknown): value is Failure =>
  typeof value === 'object' && value !== null && 'ok' in value && (value as Failure).ok === false;
/** The runner is full or busy: not a refusal, the same request is asked again (the key makes that safe). */
export const isBusy = (reply: RunnerReply): boolean => reply.status === 429 || reply.status === 503;
/** A read that did not answer 2xx or 404 decided nothing. */
const unread = (reply: RunnerReply): Failure => {
  if (refusedAuth(reply.status)) return failure('rejected');
  return failure(reply.status === 429 || reply.status >= 500 ? 'unavailable' : 'invalid_input');
};
/** The runner does not accept the `Authorization` header Lab sends, or wants one Lab was not given. */
export const refusedAuth = (status: number): boolean => status === 401 || status === 403;

export type Found =
  | { readonly kind: 'run'; readonly run: RunRecord }
  | { readonly kind: 'none' }
  | (Failure & { readonly kind: 'failed' });

/** One run by id; 404 is `none` (the runner keeps records for days, so a missing one is a vanished run). */
export async function runOf(api: RunnerApi, id: string, signal: AbortSignal): Promise<Found> {
  try {
    const reply = await api.get(id, signal);
    if (reply.status === 404) return { kind: 'none' };
    return ok(reply) ? { kind: 'run', run: reply.body as RunRecord } : { kind: 'failed', ...unread(reply) };
  } catch (error) {
    return { kind: 'failed', ...failure(classifyError(error)) };
  }
}
export interface Identity {
  readonly installation: string | undefined;
  readonly attempt: string | undefined;
}
const belongs = (run: RunRecord, who: Identity): boolean => {
  const labels = run.request?.labels ?? {};
  return labels[INSTALLATION_LABEL] === who.installation && labels[ATTEMPT_LABEL] === who.attempt;
};
/** The runs of one attempt (of one installation), newest first, found by the label the run was started with. */
export async function runsOf(
  api: RunnerApi,
  who: Identity,
  state: string | undefined,
  signal: AbortSignal,
): Promise<readonly RunRecord[] | Failure> {
  if (!who.attempt) return failure('invalid_input');
  try {
    const reply = await api.list([ATTEMPT_LABEL, who.attempt], state, signal);
    if (!ok(reply)) return unread(reply);
    const runs = (reply.body as { runs?: RunRecord[] }).runs ?? [];
    return runs.filter((run) => run.id !== undefined && belongs(run, who));
  } catch (error) {
    return failure(classifyError(error));
  }
}
