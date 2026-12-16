import type { FastifyInstance } from 'fastify';
import { requestTracing } from '@beetle/contracts/otel-export';

/**
 * One server span per private control request (decision 054), named by method and route template
 * and tagged with its run lifecycle phase. A backend `traceparent` header becomes the parent, so
 * a dispatch, collection or finalization call joins the backend's trace. The hooks record nothing
 * unless trace export started; `/healthz` never becomes a span.
 */
export function registerRequestTracing(server: FastifyInstance): void {
  const tracing = requestTracing({ component: 'agent', skip: ['/healthz'] });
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
