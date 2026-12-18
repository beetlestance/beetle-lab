import type { ChartJobResult } from '../../../../ports/chart-jobs.js';

export type ChartJobOperation =
  | { kind: 'claimChartJob'; nowMs: number }
  | { kind: 'finishChartJob'; attemptId: string; nowMs: number; result: ChartJobResult }
  | { kind: 'recoverChartJobs'; nowMs: number };
