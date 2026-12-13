import type { ApiError, Run, RunEventPage, RunEventStreamError } from '@beetle/contracts/api';
import { endFrame, errorFrame, eventFrames, reconnectFrame } from './frames.js';

export interface StreamLimits {
  readonly pollMs: number;
  readonly lifetimeMs: number;
  readonly busyTicks: number;
}
export interface PumpDependencies {
  /** The next validated page after `cursor`, through the shared read lane. */
  readonly page: (cursor: string) => Promise<RunEventPage>;
  readonly run: () => Promise<Run>;
  /** Resolves once the frame is accepted; rejects once the client is gone. */
  readonly write: (frame: string) => Promise<void>;
  readonly code: (error: unknown) => ApiError['code'];
  readonly now: () => number;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly signal: AbortSignal;
  readonly limits: StreamLimits;
}
interface PumpState {
  page: RunEventPage;
  /** The page is a successful read not yet checked against the Run's state. */
  fresh: boolean;
  /** The last tick failed with a tolerated refusal, so the next one waits first. */
  failed: boolean;
  busy: number;
  /** durableThrough of the previous caught-up read that found the Run terminal. */
  settle: number | undefined;
}
const terminal = new Set<Run['state']>(['finished', 'cancelled', 'errored']);
const retryable = new Set<ApiError['code']>(['storage_unavailable', 'capacity_unavailable']);
const frameCodes = new Set<string>([
  'malformed_request',
  'not_found',
  'capacity_unavailable',
  'storage_unavailable',
  'internal_error',
]);

async function emit(page: RunEventPage, dependencies: PumpDependencies): Promise<void> {
  for (const frame of eventFrames(page)) await dependencies.write(frame);
}
/** Ends once the Run is terminal and two caught-up reads a poll apart see the same high-water. */
async function finished(state: PumpState, dependencies: PumpDependencies): Promise<boolean> {
  const run = await dependencies.run();
  const { page } = state;
  if (!terminal.has(run.state)) state.settle = undefined;
  else if (state.settle === page.durableThrough) {
    const ended = run.state as 'finished' | 'cancelled' | 'errored';
    const { coverage, durableThrough, resumeCursor } = page;
    await dependencies.write(endFrame({ state: ended, coverage, durableThrough, resumeCursor }));
    return true;
  } else state.settle = page.durableThrough;
  return false;
}
/** One step: maybe end, maybe wait, then read and emit the next page. True means stop. */
async function tick(state: PumpState, dependencies: PumpDependencies): Promise<boolean> {
  const caughtUp = state.page.nextCursor === null;
  if (state.fresh && caughtUp) {
    if (await finished(state, dependencies)) return true;
    state.fresh = false;
  }
  if (caughtUp || state.failed) await dependencies.sleep(dependencies.limits.pollMs, dependencies.signal);
  state.failed = false;
  if (dependencies.signal.aborted) return true;
  const page = await dependencies.page(state.page.resumeCursor);
  state.page = page;
  state.fresh = true;
  await emit(page, dependencies);
  return false;
}
/** A retryable refusal skips the tick up to the limit; anything else sends one error frame. */
async function tolerate(error: unknown, state: PumpState, dependencies: PumpDependencies): Promise<boolean> {
  const code = dependencies.code(error);
  if (retryable.has(code) && ++state.busy < dependencies.limits.busyTicks) {
    state.failed = true;
    return true;
  }
  const frame: RunEventStreamError = {
    code: (frameCodes.has(code) ? code : 'internal_error') as RunEventStreamError['code'],
    retryable: retryable.has(code),
  };
  await dependencies.write(errorFrame(frame));
  return false;
}

/**
 * Streams the first page's events, then follows durable events until the Run ends, the
 * lifetime passes, a read fails beyond tolerance or the client leaves (decision 047).
 */
export async function pumpRunEvents(first: RunEventPage, dependencies: PumpDependencies): Promise<void> {
  const state: PumpState = { page: first, fresh: true, failed: false, busy: 0, settle: undefined };
  const deadline = dependencies.now() + dependencies.limits.lifetimeMs;
  await emit(first, dependencies);
  while (!dependencies.signal.aborted) {
    if (dependencies.now() >= deadline) {
      await dependencies.write(reconnectFrame);
      return;
    }
    try {
      if (await tick(state, dependencies)) return;
      state.busy = 0;
    } catch (error) {
      if (dependencies.signal.aborted || !(await tolerate(error, state, dependencies))) return;
    }
  }
}
