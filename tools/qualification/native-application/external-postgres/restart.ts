/**
 * Reads across a backend restart. By design the backend exits on a storage failure and Compose
 * restarts it, so after PostgreSQL returns it may fail-stop again before it settles; nginx then
 * answers 502 and the session may be gone. These helpers wait for a healthy backend whose restart
 * count has stopped moving, retry only gateway and transport failures, and sign in again on 401,
 * always within the caller's existing deadline.
 */
import type { ApiClientResult } from '@beetle/contracts/api';
import { value } from '../public-api.js';
import { delay } from '../external-stores/server.js';

/** The backend container as Docker reports it; null while no backend container exists. */
export interface BackendState {
  readonly id: string;
  readonly restarts: number;
  readonly running: boolean;
  readonly health: string;
}
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
export const realClock: Clock = { now: () => performance.now(), sleep: delay };
/** How long a healthy backend must keep its container and restart count before it counts as settled. */
export const STABLE_MS = 5000;
const POLL_MS = 1000;

/** What a failed public read means while the backend may be restarting. */
export function classify(error: { readonly kind: string; readonly status?: number }): 'retry' | 'reconnect' | 'fatal' {
  if (error.status === 401) return 'reconnect';
  if (error.status === 502 || error.status === 503) return 'retry';
  return error.kind === 'transport' || error.kind === 'timeout' ? 'retry' : 'fatal';
}

function healthy(state: BackendState | null): state is BackendState {
  return state !== null && state.running && state.health === 'healthy';
}
function safely(read: () => BackendState | null): BackendState | null {
  try {
    return read();
  } catch {
    // The container is being replaced between `ps` and `inspect`: treat it as not yet settled.
    return null;
  }
}

/** Resolves once the backend stays healthy, in one container with one restart count, for `STABLE_MS`. */
export async function awaitStableBackend(
  read: () => BackendState | null,
  deadline: number,
  clock: Clock = realClock,
): Promise<BackendState> {
  let candidate: BackendState | null = null;
  let since = 0;
  for (;;) {
    const state = safely(read);
    const now = clock.now();
    if (!healthy(state)) candidate = null;
    else if (candidate?.id !== state.id || candidate.restarts !== state.restarts) {
      candidate = state;
      since = now;
    } else if (now - since >= STABLE_MS) return state;
    if (now >= deadline) throw Error('The backend did not stay healthy after PostgreSQL returned');
    await clock.sleep(POLL_MS);
  }
}

export interface Tolerance<C> {
  readonly deadline: number;
  /** Waits for a settled backend, or throws once `deadline` passes. */
  stable(deadline: number): Promise<unknown>;
  /** A new session within `deadline`. */
  reconnect(deadline: number): Promise<C>;
  readonly clock?: Clock;
}

/**
 * Polls `read` until `done` holds or the deadline passes. Each read follows a settled backend;
 * 502/503, transport and timeout failures are retried and 401 signs in again. Any other failure
 * throws as `value` would, so no refusal becomes a pass.
 */
export async function pollAcrossRestarts<C, T>(
  tolerance: Tolerance<C>,
  client: C,
  read: (client: C) => Promise<ApiClientResult<T>>,
  done: (row: T) => boolean,
  missed: string,
): Promise<{ row: T; client: C }> {
  const clock = tolerance.clock ?? realClock;
  let current = client;
  await tolerance.stable(tolerance.deadline);
  while (clock.now() < tolerance.deadline) {
    const result = await read(current);
    if (result.ok) {
      if (done(result.value)) return { row: result.value, client: current };
      await clock.sleep(2000);
      continue;
    }
    const action = classify(result.error);
    if (action === 'fatal') value(result);
    await tolerance.stable(tolerance.deadline);
    if (action === 'reconnect') current = await tolerance.reconnect(tolerance.deadline);
  }
  throw Error(missed);
}
