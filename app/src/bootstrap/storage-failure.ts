import { reportFailure } from './failure.js';
/**
 * Exit is process ownership: libraries fence storage and never retry writes, and the
 * agent connection has no in-process restart. Either failure closes the backend and
 * exits 1, so the Compose restart policy starts a fresh one.
 */
export function createStorageFailureExit(
  close: () => Promise<void>,
): (error: unknown, event?: 'storage_failed' | 'agent_failed') => void {
  let started = false;
  return (error, event = 'storage_failed') => {
    if (started) return;
    started = true;
    process.exitCode = 1;
    reportFailure(event, error);
    const timer = setTimeout(() => {
      reportFailure('shutdown_deadline', error);
      process.exit(1);
    }, 10000);
    timer.unref();
    void Promise.resolve()
      .then(close)
      .then(
        () => {
          clearTimeout(timer);
          process.exit(1);
        },
        (failure) => {
          reportFailure('shutdown_failed', failure);
          clearTimeout(timer);
          process.exit(1);
        },
      );
  };
}
