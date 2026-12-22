import type { TaskRunnerSettings } from '../../engine-provider/task-runner-settings.js';

/** One answer from the runner: the status, the `Retry-After` it gave (seconds) and the parsed JSON body (or `{}`). */
export interface RunnerReply {
  readonly status: number;
  readonly retryAfterSeconds: number | undefined;
  readonly body: unknown;
}
/** The calls the contract allows (docs/system/contracts/task-runner.md); one attempt each, no retries here. */
export interface RunnerApi {
  start(request: object, idempotencyKey: string, signal: AbortSignal): Promise<RunnerReply>;
  get(id: string, signal: AbortSignal): Promise<RunnerReply>;
  stop(id: string, signal: AbortSignal): Promise<RunnerReply>;
  /** Runs carrying one caller label, optionally of one state, newest first. */
  list(label: readonly [string, string], state: string | undefined, signal: AbortSignal): Promise<RunnerReply>;
}
const MAXIMUM_REPLY_BYTES = 4 * 1_048_576;
const MAXIMUM_RETRY_AFTER_SECONDS = 60;

function retryAfter(value: string | null): number | undefined {
  if (value === null || !/^[0-9]{1,4}$/u.test(value)) return undefined;
  return Math.min(Number(value), MAXIMUM_RETRY_AFTER_SECONDS);
}
async function bounded(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAXIMUM_REPLY_BYTES) {
      await reader.cancel();
      throw new Error('task_runner_reply_limit');
    }
    chunks.push(value);
  }
  try {
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? (JSON.parse(text) as unknown) : {};
  } catch {
    return {};
  }
}
/** The runner's HTTP API with the global `fetch`: no redirects, no cookies, one attempt per call. */
export function httpApi(settings: TaskRunnerSettings, fetcher: typeof fetch = fetch): RunnerApi {
  const send = async (
    method: string,
    path: string,
    signal: AbortSignal,
    extra: { body?: object; headers?: Record<string, string> } = {},
  ): Promise<RunnerReply> => {
    const headers: Record<string, string> = { accept: 'application/json', ...extra.headers };
    if (settings.authHeader) headers.authorization = settings.authHeader;
    if (extra.body !== undefined) headers['content-type'] = 'application/json';
    const timeout = AbortSignal.timeout(settings.requestTimeoutSeconds * 1000);
    const response = await fetcher(`${settings.url}${path}`, {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.any([signal, timeout]),
      ...(extra.body !== undefined ? { body: JSON.stringify(extra.body) } : {}),
    });
    return {
      status: response.status,
      retryAfterSeconds: retryAfter(response.headers.get('retry-after')),
      body: await bounded(response),
    };
  };
  const runs = (id: string) => `/api/runs/${encodeURIComponent(id)}`;
  return {
    start: (request, idempotencyKey, signal) =>
      send(
        'POST',
        `/api/services/${encodeURIComponent(settings.service)}/tasks/${encodeURIComponent(settings.task)}/runs`,
        signal,
        { body: request, headers: { 'idempotency-key': idempotencyKey } },
      ),
    get: (id, signal) => send('GET', runs(id), signal),
    stop: (id, signal) => send('POST', `${runs(id)}/stop`, signal),
    list: ([key, value], state, signal) => {
      const query = new URLSearchParams({
        service: settings.service,
        task: settings.task,
        label: `${key}=${value}`,
        limit: '200',
      });
      if (state) query.set('state', state);
      return send('GET', `/api/runs?${query.toString()}`, signal);
    },
  };
}
