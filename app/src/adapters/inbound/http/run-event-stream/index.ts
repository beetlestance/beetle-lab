import { PassThrough } from 'node:stream';
import { markRecheck } from '../access/context.js';
import { once } from 'node:events';
import type { FastifyInstance, FastifyReply, FastifyRequest, onRequestAsyncHookHandler } from 'fastify';
import { apiMessageSchemas, RUN_EVENT_STREAM_LIMITS, RUN_EVENT_STREAM_ROUTE, validateApi } from '@beetle/contracts/api';
import type { ApiError, Run, RunEventPage, RunEventStreamQuery, RunParams } from '@beetle/contracts/api';
import { getRunEvents } from '../../../../application/run-events/index.js';
import { getRun } from '../../../../application/runs/index.js';
import { SemanticError } from '../../../../domain/namespaces/index.js';
import type { RunEventReader } from '../../../../ports/run-events.js';
import type { RunKey, RunReader } from '../../../../ports/runs.js';
import { ApiFault } from '../api-errors.js';
import { heartbeatFrame, retryFrame } from './frames.js';
import { ReadLane } from './lane.js';
import { pumpRunEvents } from './pump.js';
import type { StreamLimits } from './pump.js';

type Limits = StreamLimits & { readonly maxStreams: number; readonly heartbeatMs: number; readonly retryMs: number };
export interface RunEventStreamOptions {
  readonly reader: RunEventReader | undefined;
  readonly runs: Pick<RunReader, 'getRun'>;
  readonly authorize: onRequestAsyncHookHandler;
  /** Composition's storage error bridge; HTTP never imports SQLite. */
  readonly classify: (error: unknown) => ApiError['code'] | undefined;
  /** Tests only: shorter bounds than RUN_EVENT_STREAM_LIMITS. */
  readonly limits?: Partial<Limits>;
}
const RECHECK_MS = 15_000;
const terminal = new Set<Run['state']>(['finished', 'cancelled', 'errored']);
const headers = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Accel-Buffering': 'no',
  'X-Content-Type-Options': 'nosniff',
};
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}
/** Last-Event-ID wins over the query; an empty header is absent, as EventSource sends it. */
function startCursor(request: FastifyRequest): string | undefined {
  const header = request.headers['last-event-id'];
  if (header === undefined || header === '') return (request.query as RunEventStreamQuery).cursor;
  if (typeof header !== 'string' || !validateApi('OpaqueCursor', header).ok) throw new ApiFault('malformed_request');
  return header;
}

/**
 * The server-sent events view of listRunEvents (decision 047): same guard, reader, bounds and
 * validation. The first read is refused as normal JSON; later failures become frames.
 */
class RunEventStreams {
  private readonly lane = new ReadLane();
  private readonly open = new Set<AbortController>();
  private readonly limits: Limits;
  /** The scope the route lives in: the guard runs with it as `this`. */
  instance: FastifyInstance | undefined;
  constructor(private readonly options: RunEventStreamOptions) {
    this.limits = { ...RUN_EVENT_STREAM_LIMITS, ...options.limits };
  }
  close(): void {
    for (const controller of this.open) controller.abort();
  }
  code(error: unknown): ApiError['code'] {
    if (error instanceof ApiFault || error instanceof SemanticError) return error.code as ApiError['code'];
    return this.options.classify(error) ?? 'internal_error';
  }
  async serve(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    const reader = this.options.reader;
    if (!reader) throw new ApiFault('storage_unavailable');
    const cursor = startCursor(request);
    if (this.open.size >= this.limits.maxStreams) throw new ApiFault('rate_limited');
    const controller = new AbortController();
    this.open.add(controller);
    try {
      const params = request.params as RunParams;
      const key: RunKey = {
        scope: { kind: 'workspace', organizationId: params.organizationId, workspaceId: params.workspaceId },
        id: params.runId,
      };
      const page = (after: string | undefined) =>
        this.lane.run(
          () =>
            getRunEvents(
              { ...key, limit: RUN_EVENT_STREAM_LIMITS.pageLimit, ...(after ? { cursor: after } : {}) },
              reader,
            ),
          controller.signal,
        );
      const first = await page(cursor);
      const run = () => getRun(key, this.options.runs);
      if (terminal.has((await run()).state) && first.items.length === 0 && first.nextCursor === null) {
        this.open.delete(controller);
        return reply.code(204).header('Cache-Control', 'no-store').send();
      }
      return this.stream(request, reply, controller, first, { page, run });
    } catch (error) {
      this.open.delete(controller);
      throw error;
    }
  }
  private stream(
    request: FastifyRequest,
    reply: FastifyReply,
    controller: AbortController,
    first: RunEventPage,
    source: { page: (cursor: string) => Promise<RunEventPage>; run: () => Promise<Run> },
  ): FastifyReply {
    const { signal } = controller;
    const body = new PassThrough();
    let lastWrite = performance.now();
    const write = async (frame: string): Promise<void> => {
      if (signal.aborted || body.destroyed) throw new Error('Stream closed');
      lastWrite = performance.now();
      if (!body.write(frame))
        await once(body, 'drain', {
          signal: AbortSignal.any([signal, AbortSignal.timeout(2 * this.limits.heartbeatMs)]),
        });
    };
    const heartbeat = setInterval(
      () => {
        if (performance.now() - lastWrite >= this.limits.heartbeatMs)
          write(heartbeatFrame).catch(() => controller.abort());
      },
      Math.min(this.limits.heartbeatMs, 1000),
    );
    // Decision 077: a stream outlives its request, so the guard (principal, role, CSRF-free reads) runs again every
    // 15 seconds; a role dropped, a user disabled, a token revoked or expired, or a session ended closes it.
    const instance = this.instance;
    const recheck = setInterval(() => {
      if (!instance) return;
      markRecheck(request);
      Promise.resolve(this.options.authorize.call(instance, request, reply)).catch(() => controller.abort());
    }, RECHECK_MS);
    reply.raw.once('close', () => controller.abort());
    body.write(retryFrame(this.limits.retryMs));
    const dependencies = { ...source, write, code: (error: unknown) => this.code(error), signal, limits: this.limits };
    pumpRunEvents(first, { ...dependencies, now: () => performance.now(), sleep })
      .catch(() => undefined)
      .finally(() => {
        clearInterval(heartbeat);
        clearInterval(recheck);
        this.open.delete(controller);
        controller.abort();
        body.end();
      });
    return reply.code(200).headers(headers).send(body);
  }
}

export function registerRunEventStreamRoute(
  server: FastifyInstance,
  options: RunEventStreamOptions,
): { close(): void } {
  if (typeof options.authorize !== 'function') throw new Error('Run event stream authorization required');
  const streams = new RunEventStreams(options);
  server.register(async (scoped) => {
    streams.instance = scoped;
    scoped.addHook('onRequest', options.authorize);
    scoped.addHook('preClose', async () => streams.close());
    scoped.route({
      method: 'GET',
      url: RUN_EVENT_STREAM_ROUTE,
      schema: { params: apiMessageSchemas.RunParams, querystring: apiMessageSchemas.RunEventStreamQuery },
      handler: (request, reply) => streams.serve(request, reply),
    });
  });
  return { close: () => streams.close() };
}
