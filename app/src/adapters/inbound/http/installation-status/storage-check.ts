import type { StorageCheck } from '@beetle/contracts/api';
import { storageResult } from '../../../../domain/storage-probe/index.js';
import type { StorageReport } from '../../../../domain/storage-probe/index.js';
import { ApiFault } from '../api-errors.js';

/** A stalled disk can hold one commit for longer than any reply should wait. */
export const STORAGE_CHECK_REPLY_MS = 10_000;

/**
 * Decision 059: the owner's storage check over HTTP. One probe at a time (another gets 429
 * `rate_limited` until it ends, even after its reply gave up); the reply waits at most 10 s and is
 * `storage_unmeasured` without a data root, after a failed probe or past that deadline.
 */
export function storageChecker(
  probe: (() => Promise<StorageReport | undefined>) | undefined,
  replyMs = STORAGE_CHECK_REPLY_MS,
): () => Promise<StorageCheck> {
  let running = false;
  return async () => {
    if (!probe) return storageResult(undefined);
    if (running) throw new ApiFault('rate_limited');
    running = true;
    const measured = probe().finally(() => {
      running = false;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), replyMs);
    });
    try {
      return storageResult(await Promise.race([measured, deadline]));
    } finally {
      clearTimeout(timer);
    }
  };
}
