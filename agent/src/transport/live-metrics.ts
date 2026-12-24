import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import {
  captureLiveMetricSnapshot,
  encodeLiveMetricSnapshot,
  liveMetricScopeMatches,
  LIVE_METRIC_FRESH_MS,
} from '@beetle/contracts/api';
import type { LiveMetricScope } from '@beetle/contracts/api';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RequestIdentity } from './request-identity.js';
import type { RequestWork } from './work.js';
import { AgentHttpError } from './types.js';
import type { AgentHttpOptions } from './types.js';
const path = '/runner/v1/attempts/:attemptId/live-metrics';
/** A backend that reads the endpoint part says so. One that does not would refuse the whole frame. */
const endpointsHeader = 'x-beetle-live-endpoints';
/**
 * The same for the mark that the load has ended. Without it a held frame is not sent: unmarked, an older
 * backend would show old figures as current.
 */
const loadEndedHeader = 'x-beetle-live-load-ended';
export function liveRoute(request: FastifyRequest): boolean {
  return request.routeOptions.url === path;
}
export function registerLiveMetrics(
  server: FastifyInstance,
  options: { identity: RequestIdentity; operations: RequestWork; read: AgentHttpOptions['liveMetrics'] },
): void {
  server.get(
    path,
    {
      onRequest: async (request) => {
        const length = request.headers['content-length'];
        if (request.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0')) {
          throw new AgentHttpError(400, 'invalid_protocol');
        }
      },
    },
    async (request, reply) => {
      const scope = options.identity.key(request);
      const response = await options.operations.live(request, async (budget) => {
        if (!options.read) throw new AgentHttpError(503, 'execution_lost', 'transport');
        const value = await options.read(scope, budget);
        if (!value.ok)
          throw new AgentHttpError(
            value.reason === 'busy' ? 429 : 503,
            value.reason === 'busy' ? 'budget_unavailable' : 'execution_lost',
            'transport',
          );
        if (!Number.isFinite(value.freshUntilMonotonicMs)) throw new AgentHttpError(503, 'execution_lost', 'transport');
        const marks = request.headers[loadEndedHeader] === '1';
        if (value.held && !marks) throw new AgentHttpError(503, 'execution_lost', 'transport');
        const wanted = { endpoints: request.headers[endpointsHeader] === '1', loadEnded: marks };
        return { bytes: encodeReply(value.frame, scope, wanted), freshUntilMonotonicMs: value.freshUntilMonotonicMs };
      });
      const freshForMs = Math.floor(response.freshUntilMonotonicMs - performance.now());
      if (freshForMs <= 0 || freshForMs > LIVE_METRIC_FRESH_MS)
        throw new AgentHttpError(503, 'execution_lost', 'transport');
      reply.header('X-Beetle-Live-Fresh-For-Ms', String(freshForMs));
      reply.header('Cache-Control', 'no-store').type('application/json').send(Buffer.from(response.bytes));
      return reply;
    },
  );
}

function encodeReply(
  frame: unknown,
  scope: LiveMetricScope,
  wanted: { endpoints: boolean; loadEnded: boolean },
): Uint8Array {
  try {
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    const captured = captureLiveMetricSnapshot(frame, hash);
    if (!liveMetricScopeMatches(captured.scope, scope)) throw new Error('scope');
    const { endpoints, loadEnded, ...rest } = captured;
    return encodeLiveMetricSnapshot(
      {
        ...rest,
        ...(wanted.endpoints && endpoints ? { endpoints } : {}),
        ...(wanted.loadEnded && loadEnded ? { loadEnded } : {}),
      },
      hash,
    );
  } catch {
    throw new AgentHttpError(503, 'execution_lost', 'transport');
  }
}
