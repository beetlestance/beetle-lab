import type { FastifyInstance } from 'fastify';
import { ApiFault } from '../api-errors.js';
import { registerApiOperation } from '../api-route.js';
import type { InstallationCapacity } from '@beetle/contracts/api';

/** Reads admitted per window, backend-wide: behind the bundled proxy every peer is loopback. */
export const CAPACITY_READS_PER_WINDOW = 60;
export const CAPACITY_WINDOW_MS = 60_000;

/** The sign-in limiter's fixed window on a monotonic clock; a clock step back reopens nothing. */
export class FixedWindow {
  private start = Number.NEGATIVE_INFINITY;
  private used = 0;
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => performance.now(),
  ) {}
  admit(): void {
    const now = this.now();
    if (now - this.start >= this.windowMs) {
      this.start = now;
      this.used = 0;
    }
    if (this.used >= this.limit) throw new ApiFault('rate_limited');
    this.used += 1;
  }
}

/**
 * The unauthenticated capacity read (decision 047), in its own scope without the session guard.
 * The window is checked before any storage read, and every reply is no-store.
 */
export function registerCapacityRoute(
  server: FastifyInstance,
  read: () => Promise<InstallationCapacity>,
  window: FixedWindow = new FixedWindow(CAPACITY_READS_PER_WINDOW, CAPACITY_WINDOW_MS),
): void {
  server.register(async (scoped) => {
    scoped.addHook('onRequest', async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
      window.admit();
    });
    registerApiOperation(scoped, 'getInstallationCapacity', read);
  });
}
