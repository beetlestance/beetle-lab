import { useCallback, useEffect, useRef, useState } from 'react';
import { CHECKED_EVENT, cachedLatest, checkNow, isNewer, parseVersion, type LatestCheck } from './model.js';

const browserFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

/**
 * What the last check says about `installed`:
 * - `none`: no check has finished in this browser (off, never run, or storage unavailable);
 * - `current`: the latest release is not newer;
 * - `available`: `latest` is newer. Which versions it upgrades from is the release's own
 *   business (its notes name the oldest); the UI assumes no path;
 * - `failed`: the last attempt failed; `known` is the newest release an earlier success found;
 * - `development`: the installation has no release version to compare.
 */
export type CheckView =
  | { kind: 'none' }
  | { kind: 'current'; latest: string; checkedAt: number }
  | { kind: 'available'; latest: string; checkedAt: number }
  | { kind: 'failed'; checkedAt: number; succeededAt: number | null; known: string | null }
  | { kind: 'development'; latest: string; checkedAt: number };

export function checkView(installed: string | null, record: LatestCheck | null): CheckView {
  if (!record) return { kind: 'none' };
  const { checkedAt, version } = record;
  if (record.failed) return { kind: 'failed', checkedAt, succeededAt: record.succeededAt, known: version };
  if (!version) return { kind: 'none' };
  if (!installed || !parseVersion(installed)) return { kind: 'development', latest: version, checkedAt };
  if (!isNewer(version, installed)) return { kind: 'current', latest: version, checkedAt };
  return { kind: 'available', latest: version, checkedAt };
}

/** A newer release is known (from this or an earlier successful check): Prepare is the primary action. */
export const upgradeKnown = (installed: string | null, record: LatestCheck | null) =>
  !!installed && !!parseVersion(installed) && !!record?.version && isNewer(record.version, installed);

/**
 * Settings › Installation › Upgrade's check: starts from the last recorded check (the daily one
 * included) and `check()` asks GitHub now. Leaving the screen abandons a check in flight.
 */
export function useReleaseCheck(installed: string | null, fetcher: typeof fetch = browserFetch) {
  const [record, setRecord] = useState<LatestCheck | null>(cachedLatest);
  const [checking, setChecking] = useState(false);
  const running = useRef<AbortController | null>(null);
  useEffect(() => {
    // The shell's daily check may finish while this screen is open.
    const reread = () => {
      if (!running.current) setRecord(cachedLatest());
    };
    window.addEventListener(CHECKED_EVENT, reread);
    return () => {
      window.removeEventListener(CHECKED_EVENT, reread);
      running.current?.abort();
    };
  }, []);
  const check = useCallback(async () => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setChecking(true);
    const result = await checkNow(fetcher, controller.signal);
    if (controller.signal.aborted) return;
    running.current = null;
    setChecking(false);
    if (result) setRecord(result);
  }, [fetcher]);
  return { view: checkView(installed, record), upgrade: upgradeKnown(installed, record), checking, check };
}
