import { createHash } from 'node:crypto';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import type { Metadata } from '../adapters/outbound/sqlite/index.js';
import { throwCloseFailures } from './application-close.js';
import type { ReadView } from './download-routes.js';
import { createRunLiveHistoryService } from '../application/run-live-history/index.js';
import { registerRunLiveHistoryRoutes } from '../adapters/inbound/http/run-live-history/index.js';
import { openHistoryIndex } from './history-index.js';
import { createRunComparisonService } from '../application/run-comparison/index.js';
import { registerRunComparisonRoutes } from '../adapters/inbound/http/run-comparison/index.js';
import { createRunLiveMetricsService } from '../application/run-live-metrics/index.js';
import { registerRunLiveMetricRoutes } from '../adapters/inbound/http/run-live-metrics/index.js';
import { createRunMetricsService } from '../application/run-metrics/index.js';
import { registerRunMetricRoutes } from '../adapters/inbound/http/run-metrics/index.js';
import { logRepeated } from '../application/backoff/index.js';

const digest = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** Result history, comparisons and the live views of a run. */
export function metricRoutes(
  server: FastifyInstance,
  store: Metadata,
  agent: ReadView | undefined,
  authorize: onRequestAsyncHookHandler,
  historical: boolean,
) {
  const historyService = createRunMetricsService({
    artifacts: store.runArtifacts,
    ...(agent?.publishedBytes ? { bytes: agent.publishedBytes } : {}),
    createDigest: () => {
      const hash = createHash('sha256');
      return {
        update: (bytes) => {
          hash.update(bytes);
        },
        hex: () => hash.digest('hex'),
      };
    },
  });
  const index = openHistoryIndex(
    store,
    !historical && agent?.publishedBytes ? historyService : undefined,
    async (problem) => {
      // The server has no request logger, so `server.log` would drop this.
      const line = { event: 'history_summary_index_failure', problem };
      logRepeated(JSON.stringify([line.event, problem]), line);
    },
  );
  const history = registerRunMetricRoutes(server, {
    authorize,
    service: historyService,
    stoppedHistory: store.stoppedHistory,
  });
  const comparisons = registerRunComparisonRoutes(server, {
    authorize,
    service: createRunComparisonService({
      runs: store.runs,
      results: store.results,
      suites: store.suites,
      metrics: historyService,
      agents: store.agents,
      digest,
    }),
  });
  const live = registerRunLiveMetricRoutes(server, {
    authorize,
    service: createRunLiveMetricsService({
      executions: store.executions,
      ...(agent?.liveMetrics ? { gateway: { liveMetrics: agent.liveMetrics } } : {}),
      hash: digest,
      monotonic: () => performance.now(),
    }),
  });
  const liveHistory = registerRunLiveHistoryRoutes(server, {
    authorize,
    service: createRunLiveHistoryService({
      executions: store.executions,
      ...(agent?.liveHistory ? { gateway: { liveHistory: agent.liveHistory } } : {}),
      interim: store.liveHistory,
      hash: digest,
    }),
  });
  return {
    historySummaryState: index.state,
    close: async () => {
      throwCloseFailures(
        await Promise.allSettled([
          index.close(),
          history.close(),
          live.close(),
          liveHistory.close(),
          comparisons.close(),
        ]),
      );
    },
  };
}
