import { ENGINE_LINK_INPUT_EXIT, ENGINE_LINK_LOST_EXIT } from '@beetle/contracts/engine-link';
import type { EngineStatus } from '../../engine-provider/types.js';

/** The parts of a run record this provider reads (the contract's "run" object). */
export interface RunRecord {
  id?: string;
  state?: string;
  reason?: string | null;
  exit_code?: number | null;
  oom_killed?: boolean;
  request?: { labels?: Record<string, string> };
}
const ACTIVE = new Set(['pending', 'running']);
export const isActive = (run: RunRecord): boolean => run.state !== undefined && ACTIVE.has(run.state);
export const lost = (id: string): EngineStatus => ({
  id,
  state: 'exited',
  exitCode: ENGINE_LINK_LOST_EXIT,
  oomKilled: false,
});
/** The engine could not be set up at all: the run closes `setup_failed`, as for an input that cannot be trusted. */
export const unstartable = (id: string): EngineStatus => ({
  id,
  state: 'exited',
  exitCode: ENGINE_LINK_INPUT_EXIT,
  oomKilled: false,
});
export const running = (id: string): EngineStatus => ({ id, state: 'running', exitCode: null, oomKilled: false });

/**
 * One run record as the engine status the supervisor settles on (decision 075). `pending` and `running` are both
 * `running`: the runner holds the run and the engine's own reporting says more. `oom_killed` is the OOM evidence
 * Docker gives as a flag. A run the runner ended for its own reasons (failed to start, over its runtime, reaped,
 * replaced) or one without an exit code is the reporter's lost exit, so the run closes `runtime_lost`; a stop Lab
 * did not ask for reads the same way.
 */
export function statusOf(run: RunRecord, id: string, stopRequested: boolean): EngineStatus {
  if (isActive(run)) return running(id);
  if (run.state !== 'exited') return lost(id);
  const code = run.exit_code;
  if (run.oom_killed === true && typeof code === 'number')
    return { id, state: 'exited', exitCode: code, oomKilled: true };
  if (typeof code !== 'number') return lost(id);
  const ours = run.reason === 'completed' || (run.reason === 'stopped' && stopRequested);
  return ours ? { id, state: 'exited', exitCode: code, oomKilled: false } : lost(id);
}
