import type { FastifyInstance } from 'fastify';
import { requestTracing } from '@beetle/contracts/otel-export';

/**
 * One server span per public API request (decision 054), named by method and route template.
 * The hooks record nothing unless trace export started; health probes never become spans.
 * Span attributes come only from the method, route template, status and UUID route parameters.
 */
export function registerRequestTracing(server: FastifyInstance): void {
  const tracing = requestTracing({ component: 'backend', skip: ['/healthz', '/health/ready'] });
  server.addHook('onRequest', (request, _reply, done) => {
    tracing.onRequest(request);
    done();
  });
  server.addHook('onResponse', (request, reply, done) => {
    tracing.onResponse(request, reply.statusCode);
    done();
  });
  server.addHook('onRequestAbort', (request, done) => {
    tracing.onAbort(request);
    done();
  });
}
