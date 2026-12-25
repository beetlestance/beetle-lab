import type { AccessStore } from '../../ports/access.js';
import { logRepeated } from '../backoff/index.js';

const FIRST_MS = 60_000;
/** Between two batches while more is due, so other storage work goes in between. */
const NEXT_MS = 1000;
const IDLE_MS = 60 * 60_000;
const RETRY_MS = 10 * 60_000;

/**
 * Decision 101: removes audit entries older than the installation keeps them, one small batch at a time, for as long
 * as the backend runs. A failed batch is logged and tried again later; it never stops the backend.
 */
export function startAuditCleanup(store: Pick<AccessStore, 'pruneAudit'>): { close(): Promise<void> } {
  let closed = false;
  let removed = 0;
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (delay: number): void => {
    if (closed) return;
    timer = setTimeout(() => {
      active = batch().then(schedule);
    }, delay);
    timer.unref();
  };
  /** Returns the wait before the next one. */
  async function batch(): Promise<number> {
    try {
      const result = await store.pruneAudit(new Date().toISOString());
      removed += result.removed;
      if (result.more) return NEXT_MS;
      // One line for a whole pass, and none for a pass that found nothing.
      if (removed > 0) log({ event: 'audit_entries_removed', count: removed, keptDays: result.keptDays });
      removed = 0;
      return IDLE_MS;
    } catch {
      if (!closed) logRepeated('audit_cleanup_failed', { component: 'backend', event: 'audit_cleanup_failed' });
      return RETRY_MS;
    }
  }
  schedule(FIRST_MS);
  return {
    close: async () => {
      closed = true;
      clearTimeout(timer);
      await active;
    },
  };
}
function log(line: Record<string, unknown>): void {
  process.stderr.write(`${JSON.stringify({ component: 'backend', ...line })}\n`);
}
