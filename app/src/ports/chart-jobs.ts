import type { EventBinding } from './events.js';

/** Why a stopped run's chart could not be rebuilt (decision 065). Nothing is retried or resumed. */
export const CHART_JOB_REASONS = ['timeout', 'limit', 'malformed', 'queue_full', 'missing', 'interrupted'] as const;
export type ChartJobReason = (typeof CHART_JOB_REASONS)[number];
/** The queue holds one running job and this many waiting ones; the next is refused `queue_full`. */
export const CHART_JOB_WAITING = 8;

export interface ClaimedChartJob {
  readonly binding: EventBinding;
  readonly path: 'source' | 'absence';
  /** The canonical stopped archive hold the agent committed (decision 073). */
  readonly hold: string;
}
export type ChartJobResult =
  | { readonly ok: true; readonly json: string; readonly digest: string }
  | { readonly ok: false; readonly reason: ChartJobReason };

/** The durable queue of the chart worker. One job runs at a time; claiming marks it running. */
export interface ChartJobStore {
  /** Fails queued jobs whose hold expired with `missing`, then starts the oldest queued job if none runs. */
  claim(nowMs: number): Promise<ClaimedChartJob | null>;
  /** Records the outcome of the running job; a job that is no longer running is left alone. */
  finish(attemptId: string, nowMs: number, result: ChartJobResult): Promise<void>;
  /** After a restart: every job that was running ended with the backend, so records `interrupted`. */
  recover(nowMs: number): Promise<number>;
}
