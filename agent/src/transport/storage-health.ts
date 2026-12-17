import type { FastifyInstance } from 'fastify';
import { storageStalls } from '../storage-stall/index.js';
export type StorageStatus = 'ready' | 'closing' | 'unavailable';
/** The Journal's rolling p99 operation time; null before any operation in the window. */
export type StorageLatency = () => { readonly p99Ms: number | null };
/** A fixed reason while a native file operation outside the Journal is past its bound. */
export type StorageStall = () => 'storage_stalled' | null;
/** Staging and collection share this process monitor. */
export const fileStall: StorageStall = () => (storageStalls.stalled() ? 'storage_stalled' : null);
/** Idle and thermal readings of the published frame, diagnostics only; null when unmeasured. */
export type HealthSensors = () => { readonly idle: boolean | null; readonly thermalCelsius: number | null } | null;
/**
 * Private component health, with no database command, authentication or user payload.
 * Ready storage is not enough: an agent that has been unable to offer capacity for a
 * while (`capabilities`, a fixed reason code) is reported unavailable too, as is a stalled
 * staging or collection file operation (`stall: storage_stalled`) until it returns; nothing
 * exits for a stall. Storage latency and sensors are diagnostics only: they never change the status code.
 */
export function registerStorageHealth(
  server: FastifyInstance,
  status: () => StorageStatus,
  capabilities: () => string | null = () => null,
  latency: StorageLatency = () => ({ p99Ms: null }),
  { stall = fileStall, sensors = () => null }: { stall?: StorageStall; sensors?: HealthSensors } = {},
): void {
  server.get('/healthz', async (_request, reply) => {
    const storage = status();
    const gap = storage === 'ready' ? capabilities() : null;
    const stalled = storage === 'ready' ? stall() : null;
    const ok = storage === 'ready' && gap === null && stalled === null;
    return reply
      .header('Cache-Control', 'no-store')
      .code(ok ? 200 : 503)
      .send({
        status: ok ? 'ok' : 'unavailable',
        storage,
        storageLatency: { p99Ms: latency().p99Ms },
        ...(gap ? { capabilities: gap } : {}),
        ...(stalled ? { stall: stalled } : {}),
        ...readSensors(sensors),
      });
  });
}
function readSensors(sensors: HealthSensors) {
  try {
    const value = sensors();
    return value ? { sensors: { idle: value.idle, thermalCelsius: value.thermalCelsius } } : {};
  } catch {
    return {};
  }
}
