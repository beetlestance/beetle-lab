import type { FastifyInstance } from 'fastify';
export type StorageStatus = 'ready' | 'closing' | 'unavailable';
/**
 * Private component health, with no database command, authentication or user payload.
 * Ready storage is not enough: an agent that has been unable to offer capacity for a
 * while (`capabilities`, a fixed reason code) is reported unavailable too.
 */
export function registerStorageHealth(
  server: FastifyInstance,
  status: () => StorageStatus,
  capabilities: () => string | null = () => null,
): void {
  server.get('/healthz', async (_request, reply) => {
    const storage = status();
    const gap = storage === 'ready' ? capabilities() : null;
    const ok = storage === 'ready' && gap === null;
    return reply
      .header('Cache-Control', 'no-store')
      .code(ok ? 200 : 503)
      .send({ status: ok ? 'ok' : 'unavailable', storage, ...(gap ? { capabilities: gap } : {}) });
  });
}
