/**
 * Where `task-runner` starts engines: any service that speaks the task runner contract
 * ([docs/system/contracts/task-runner.md](../../../docs/system/contracts/task-runner.md), decision 061). One
 * service and one task name on it; the operator registered the engine image, its security settings and the
 * ceilings Lab may ask for there.
 */
export interface TaskRunnerSettings {
  /** The runner's base URL (`http` or `https`, no credentials, no query); the contract's paths start at `/api`. */
  readonly url: string;
  /** The runner's name for the service that owns the task. */
  readonly service: string;
  /** The task that runs one engine. */
  readonly task: string;
  /** Sent verbatim as the `Authorization` header when the runner wants one. */
  readonly authHeader?: string;
  /** Longest one HTTP call may take, in seconds. */
  readonly requestTimeoutSeconds: number;
  /** How long `start` keeps asking while the runner answers 429 or 503, in seconds (at most 25). */
  readonly holdSeconds: number;
}
const keys = ['url', 'service', 'task', 'authHeader', 'requestTimeoutSeconds', 'holdSeconds'] as const;
/** The runner's own name alphabet for services and tasks. */
const component = /^[a-z0-9_-]{1,63}$/u;
export const TASK_RUNNER_HOLD_MAXIMUM_SECONDS = 25;

function known(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return Object.keys(raw).every((key) => (keys as readonly string[]).includes(key))
    ? (raw as Record<string, unknown>)
    : undefined;
}
function address(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 512) return undefined;
  try {
    const url = new URL(value);
    const ok =
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === '';
    return ok ? url.toString().replace(/\/+$/u, '') : undefined;
  } catch {
    return undefined;
  }
}
function name(value: unknown): string | undefined {
  return typeof value === 'string' && component.test(value) ? value : undefined;
}
function header(value: unknown): { authHeader?: string } | undefined {
  if (value === undefined) return {};
  const ok =
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 2048 &&
    !Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) > 126);
  return ok ? { authHeader: value } : undefined;
}
function seconds(value: unknown, fallback: number, maximum: number): number | undefined {
  const chosen = value ?? fallback;
  return typeof chosen === 'number' && Number.isSafeInteger(chosen) && chosen >= 1 && chosen <= maximum
    ? chosen
    : undefined;
}
/** Strict parse of `engineProvider.taskRunner`; undefined means it is invalid. */
export function parseTaskRunnerSettings(raw: unknown): TaskRunnerSettings | undefined {
  const input = known(raw);
  if (!input) return undefined;
  const url = address(input.url);
  const service = name(input.service);
  const task = name(input.task);
  const auth = header(input.authHeader);
  const requestTimeoutSeconds = seconds(input.requestTimeoutSeconds, 10, 30);
  const holdSeconds = seconds(input.holdSeconds, TASK_RUNNER_HOLD_MAXIMUM_SECONDS, TASK_RUNNER_HOLD_MAXIMUM_SECONDS);
  if (!url || !service || !task || !auth || !requestTimeoutSeconds || !holdSeconds) return undefined;
  return { url, service, task, requestTimeoutSeconds, holdSeconds, ...auth };
}
