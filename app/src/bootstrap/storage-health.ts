import type { FastifyInstance } from 'fastify';
import { storageStalls } from '../adapters/outbound/files/custody/stalls.js';
export type StorageStatus = 'ready' | 'closing' | 'unavailable';
/** The metadata database's rolling p99 operation time; null before any operation in the window. */
export type StorageLatency = () => { readonly p99Ms: number | null };
/**
 * A fixed reason while a native file operation outside the database is past its bound
 * (`storage_stalled`), or while the bound external artefact store does not answer
 * (`object_store_unreachable`, decision 044).
 */
export type StorageStall = () => 'storage_stalled' | 'object_store_unreachable' | null;
/** Output publication, deletion, history reads and upload staging share this process monitor. */
export const fileStall: StorageStall = () => (storageStalls.stalled() ? 'storage_stalled' : null);
/** The file stall first, then the external store's; either keeps `/healthz` at 503. */
export function combinedStall(store?: { stall(): 'object_store_unreachable' | null }): StorageStall {
  return store ? () => fileStall() ?? store.stall() : fileStall;
}
/** Why `/health/ready` refuses new work, after the fence: a stall, low space (decision 053), the store. */
export type ReadinessRefusal = () => 'storage_stalled' | 'storage_low' | 'object_store_unreachable' | null;
/** Low space is not a fault, so it is named by readiness only, never by `/healthz`. */
export function readinessRefusal(
  store?: { stall(): 'object_store_unreachable' | null },
  low: () => unknown = () => null,
): ReadinessRefusal {
  return () => fileStall() ?? (low() ? 'storage_low' : null) ?? store?.stall() ?? null;
}
/**
 * Private component health, with no database command, authentication or user payload.
 * Storage latency is diagnostics only: it never changes the status code. A stalled file
 * operation (`storage_stalled`) or an unreachable external store (`object_store_unreachable`)
 * does, until it recovers; nothing exits for either.
 */
export function registerStorageHealth(
  server: FastifyInstance,
  status: () => StorageStatus,
  latency: StorageLatency = () => ({ p99Ms: null }),
  stall: StorageStall = fileStall,
): void {
  server.get('/healthz', async (_request, reply) => {
    const storage = status();
    const stalled = storage === 'ready' ? stall() : null;
    const ok = storage === 'ready' && stalled === null;
    return reply
      .header('Cache-Control', 'no-store')
      .code(ok ? 200 : 503)
      .send({
        status: ok ? 'ok' : 'unavailable',
        storage,
        storageLatency: { p99Ms: latency().p99Ms },
        ...(stalled ? { stall: stalled } : {}),
      });
  });
}

/**
 * Public readiness for load balancers and the host upgrade tool: no authentication and no
 * installation facts beyond whether this backend takes new work. A fenced backend serves
 * reads but is not ready for new work until the upgrade is activated, nor is one draining,
 * nor one whose file storage is stalled (`storage_stalled`, until the operation returns), nor one
 * whose data root is low on space (`storage_low`, decision 053), nor one whose external artefact
 * store does not answer (`object_store_unreachable`).
 * The fence reason wins over a stall: the host tool's candidate check expects `upgrade_pending`.
 */
export function registerReadiness(
  server: FastifyInstance,
  status: () => StorageStatus,
  closed: () => boolean,
  stall: ReadinessRefusal = fileStall,
): void {
  server.get('/health/ready', async (_request, reply) => {
    const storage = status();
    const fenced = storage === 'ready' && closed();
    const stalled = storage === 'ready' && !fenced ? stall() : null;
    const ready = storage === 'ready' && !fenced && stalled === null;
    const reason = storage !== 'ready' ? storage : fenced ? 'upgrade_pending' : stalled;
    return reply
      .header('Cache-Control', 'no-store')
      .code(ready ? 200 : 503)
      .send({ status: ready ? 'ready' : 'not_ready', reason });
  });
}
