import type { ClaimedChartJob } from '../../../ports/chart-jobs.js';
import { ChartJobs, chartJobOperation } from './chart-jobs/index.js';
import type { ChartJobOperation } from './chart-jobs/operations.js';
import type { SqlConnection } from './connection.js';
import { LiveHistories, liveHistoryOperation } from './live-history/index.js';
import type { LiveHistoryOperation } from './live-history/operations.js';
import type { LiveHistoryValue } from './live-history/operations.js';

/** Work the backend's own loops ask of the store: the chart worker's queue and the interim history. */
export type BackgroundJobOperation = ChartJobOperation | LiveHistoryOperation;
export const backgroundJobOperation = (input: unknown): input is BackgroundJobOperation =>
  chartJobOperation(input) || liveHistoryOperation(input);
export function executeBackgroundJob(
  db: SqlConnection,
  operation: BackgroundJobOperation,
): ClaimedChartJob | number | null | LiveHistoryValue {
  return liveHistoryOperation(operation)
    ? new LiveHistories(db).execute(operation)
    : new ChartJobs(db).execute(operation);
}
