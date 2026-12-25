import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { K6_NATIVE_LOG_DEFAULT_DAYS } from '@beetle/contracts/k6-native-log';
import { registerExportRoutes } from '../adapters/inbound/http/exports/index.js';
import { registerRunArtifactRoutes } from '../adapters/inbound/http/run-artifacts/index.js';
import { registerRunProfileRoute } from '../adapters/inbound/http/run-artifacts/profiles.js';
import { createProfileSummarizer } from './chart-worker/profiles.js';
import { createEndpointArchiveReader } from './chart-worker/endpoints.js';
import type { Metadata } from '../adapters/outbound/sqlite/index.js';
import { throwCloseFailures } from './application-close.js';
import type { AgentRuntime } from './agent-runtime.js';
export type ReadView = Partial<Pick<AgentRuntime, 'publishedBytes' | 'liveMetrics' | 'liveHistory'>> & {
  readonly dataRoot?: string;
};
const digest = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** Run artefact and export content routes; the raw k6 log window is decision 046's. */
export function downloadRoutes(
  server: FastifyInstance,
  store: Metadata,
  agent: ReadView | undefined,
  authorize: onRequestAsyncHookHandler,
  {
    historical,
    nativeLogDays = K6_NATIVE_LOG_DEFAULT_DAYS,
  }: { historical: boolean; nativeLogDays?: number | undefined },
) {
  const { publishedBytes: bytes, dataRoot } = agent ?? {};
  const runs = registerRunArtifactRoutes(server, {
    reader: store.runArtifacts,
    authorize,
    // A restored copy is read-only: it can record nothing.
    audit: historical ? undefined : store.access,
    nativeLog: { runs: store.runs, days: nativeLogDays, now: () => Date.now() },
    ...(bytes ? { bytes } : {}),
  });
  registerRunProfileRoute(server, {
    runs: store.runs,
    artifacts: store.runArtifacts,
    // The chart worker's spool (decision 065) also carries profiles to it (decision 084).
    summarizer: dataRoot ? createProfileSummarizer(join(dataRoot, 'chart-work')) : undefined,
    endpoints: dataRoot ? createEndpointArchiveReader(join(dataRoot, 'chart-work')) : undefined,
    authorize,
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
