/**
 * Bounded export diagnostics (decisions 045 and 054): at most one line per window, without error
 * text. Export errors can carry endpoint details or collector replies, which stay out of service
 * logs like other diagnostics.
 */
type Write = (line: string) => void;
const REPORT_WINDOW_MS = 60_000;

/** Writes `message` at most once a minute, counting the calls in between into the next line. */
export function boundedReport(message: string, write: Write, now: () => number = Date.now): () => void {
  let windowStart: number | undefined;
  let suppressed = 0;
  return () => {
    try {
      const time = now();
      if (windowStart !== undefined && time - windowStart < REPORT_WINDOW_MS) {
        suppressed = Math.min(suppressed + 1, Number.MAX_SAFE_INTEGER);
        return;
      }
      const more = suppressed > 0 ? ` (${suppressed} more since the last report)` : '';
      write(`Beetle Lab OpenTelemetry ${message}${more}.\n`);
      windowStart = time;
      suppressed = 0;
    } catch {
      /* A diagnostic never reaches a request or a run. */
    }
  };
}
/** A failed or timed-out export: the batch was dropped. */
export function boundedFailureLog(write: Write, now: () => number = Date.now): () => void {
  return boundedReport('export failed; the data was dropped', write, now);
}
/** A record that met a full queue: it was dropped. */
export function boundedDropLog(write: Write, now: () => number = Date.now): () => void {
  return boundedReport('export queue was full; a record was dropped', write, now);
}

const CLOSE_LIMIT_MS = 2000;
/** Waits for `work` at most 2 s; never rejects, and a rejection counts as a failure. */
export async function boundedWait(work: Promise<unknown>, failed: () => void): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, CLOSE_LIMIT_MS);
  });
  await Promise.race([work.catch(failed), limit]);
  clearTimeout(timer);
}
