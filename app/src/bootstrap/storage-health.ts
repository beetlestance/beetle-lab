import type { FastifyInstance } from 'fastify';
export type StorageStatus = 'ready' | 'closing' | 'unavailable';
/** The metadata database's rolling p99 operation time; null before any operation in the window. */
export type StorageLatency = () => { readonly p99Ms: number | null };
/**
 * Private component health, with no database command, authentication or user payload.
 * Storage latency is diagnostics only: it never changes the status code.
 */
export function registerStorageHealth(
  server: FastifyInstance,
  status: () => StorageStatus,
  latency: StorageLatency = () => ({ p99Ms: null }),
): void {
  server.get('/healthz', async (_request, reply) => {
    const storage = status();
    return reply
      .header('Cache-Control', 'no-store')
      .code(storage === 'ready' ? 200 : 503)
      .send({
        status: storage === 'ready' ? 'ok' : 'unavailable',
        storage,
        storageLatency: { p99Ms: latency().p99Ms },
      });
  });
}

/**
 * Public readiness for load balancers and the host upgrade tool: no authentication and no
 * installation facts beyond whether this backend takes new work. A fenced backend serves
 * reads but is not ready for new work until the upgrade is activated, nor is one draining.
 */
export function registerReadiness(server: FastifyInstance, status: () => StorageStatus, closed: () => boolean): void {
  server.get('/health/ready', async (_request, reply) => {
    const storage = status();
    const fenced = closed();
    const ready = storage === 'ready' && !fenced;
    const reason = storage !== 'ready' ? storage : fenced ? 'upgrade_pending' : null;
    return reply
      .header('Cache-Control', 'no-store')
      .code(ready ? 200 : 503)
      .send({ status: ready ? 'ready' : 'not_ready', reason });
  });
}
