import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { K6_NATIVE_LOG_DEFAULT_DAYS } from '@beetle/contracts/k6-native-log';
import { registerExportRoutes } from '../adapters/inbound/http/exports/index.js';
import { registerRunArtifactRoutes } from '../adapters/inbound/http/run-artifacts/index.js';
import type { Metadata } from '../adapters/outbound/sqlite/index.js';
import { throwCloseFailures } from './application-close.js';
import type { AgentRuntime } from './agent-runtime.js';
export type ReadView = Partial<Pick<AgentRuntime, 'publishedBytes' | 'liveMetrics' | 'liveHistory'>>;
const digest = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** Run artefact and export content routes; the raw k6 log window is decision 046's. */
export function downloadRoutes(
  server: FastifyInstance,
  store: Metadata,
  agent: ReadView | undefined,
  authorize: onRequestAsyncHookHandler,
  nativeLogDays = K6_NATIVE_LOG_DEFAULT_DAYS,
) {
  const bytes = agent?.publishedBytes;
  const runs = registerRunArtifactRoutes(server, {
    reader: store.runArtifacts,
    authorize,
    nativeLog: { runs: store.runs, days: nativeLogDays, now: () => Date.now() },
    ...(bytes ? { bytes } : {}),
  });
  const exports = registerExportRoutes(server, {
    store: store.exports,
    runs: store.runs,
    outputs: store.exportOutputs,
    newId: randomUUID,
    digest,
    now: () => new Date().toISOString(),
    authorize,
    ...(bytes ? { bytes } : {}),
  });
  return {
    close: async () => {
      throwCloseFailures(await Promise.allSettled([runs.close(), exports.close()]));
    },
  };
}
