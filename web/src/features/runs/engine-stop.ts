import type { Run } from '@beetle/contracts/api';
import { formatBytes } from '../run-results/format.js';
import type { Timeline } from './timeline/projection.js';

/**
 * Why the engine stopped, from recorded evidence only: the agent's `runtime.exited`
 * record, the run's stored reason, or (before either arrives) a sampled container peak
 * at the memory budget while live metrics have gone quiet.
 */
export type EngineStop =
  | { kind: 'memory'; confirmed: boolean; budgetBytes: number; peakBytes: number | null }
  | { kind: 'exited'; exitCode: number | null; reason: string };

/** docker-stats samples every few seconds, so the recorded peak lands just under the hard limit. */
export const memoryLimitShare = 0.98;

type Evidence = Pick<Timeline, 'memory' | 'exit'> | null | undefined;

const atLimit = (peak: number | null, budget: number) =>
  peak !== null && budget > 0 && peak >= budget * memoryLimitShare;

/**
 * `quiet` means the live window stopped updating; only then does a peak at the budget
 * count as a stop that the agent has not confirmed yet.
 */
export function engineStop(run: Pick<Run, 'reason' | 'budget'>, evidence: Evidence, quiet = false): EngineStop | null {
  const exit = evidence?.exit ?? null;
  const memory = { kind: 'memory' as const, budgetBytes: run.budget.memoryBytes, peakBytes: peakOf(evidence) };
  if (memoryKilled(run, exit)) return { ...memory, confirmed: true };
  // k6 also exits non-zero when thresholds fail, so only a recorded reason marks an early stop.
  if (exit?.reason) return { kind: 'exited', exitCode: exit.exitCode, reason: exit.reason.replaceAll('_', ' ') };
  if (!exit && quiet && atLimit(memory.peakBytes, memory.budgetBytes)) return { ...memory, confirmed: false };
  return null;
}

const peakOf = (evidence: Evidence) => evidence?.memory?.peakBytes ?? null;

function memoryKilled(run: Pick<Run, 'reason'>, exit: Timeline['exit']): boolean {
  return exit?.oomKilled === true || exit?.reason === 'memory_limit' || run.reason === 'memory_limit';
}

/** "peak 511.4 MB of its 512 MB budget", or the budget alone when no sample was recorded. */
export function memoryFigures(stop: Extract<EngineStop, { kind: 'memory' }>): string {
  const budget = formatBytes(stop.budgetBytes) ?? `${stop.budgetBytes} bytes`;
  const peak = formatBytes(stop.peakBytes, stop.budgetBytes);
  return peak ? `peak ${peak} of its ${budget} budget` : `${budget} budget`;
}

/** One line that leads with the cause. */
export function engineStopTitle(stop: EngineStop): string {
  if (stop.kind === 'exited') return 'k6 stopped before the run finished';
  return stop.confirmed ? 'k6 ran out of memory and was stopped' : 'k6 reached its memory limit';
}

export function engineStopSentence(stop: EngineStop): string {
  if (stop.kind === 'exited') {
    const code = stop.exitCode === null ? 'without an exit code' : `with code ${stop.exitCode}`;
    if (stop.reason === 'runtime lost') return `The engine was lost before the run finished (it exited ${code}).`;
    return `The engine exited ${code}: ${stop.reason}.`;
  }
  if (stop.confirmed) return `The agent stopped k6 at the memory limit: ${memoryFigures(stop)}.`;
  return `Container memory reached ${memoryFigures(stop)} and live figures stopped. Waiting for the agent to confirm the stop.`;
}
