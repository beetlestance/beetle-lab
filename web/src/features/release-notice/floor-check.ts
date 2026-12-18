import { useCallback, useEffect, useRef, useState } from 'react';
import { cachedFloor, readFloor } from './floor.js';

const browserFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

/**
 * What this screen knows of a newer release's floor: `none` without a newer release, `unread`
 * before Prepare asks, `reading`, `known` (from this read or an earlier one) or `failed`.
 */
export type FloorStatus = 'none' | 'unread' | 'reading' | 'known' | 'failed';
interface Outcome {
  readonly version: string;
  readonly status: 'reading' | 'known' | 'failed';
  readonly floor: string | null;
}

/** The floor of `target` (decision 071); `read()` asks GitHub once unless it is recorded. Leaving abandons it. */
export function useTargetFloor(target: string | null, fetcher: typeof fetch = browserFetch) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const read = useCallback(async () => {
    if (!target || cachedFloor(target)) return;
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setOutcome({ version: target, status: 'reading', floor: null });
    const floor = await readFloor(fetcher, target, controller.signal);
    if (floor === undefined) return;
    running.current = null;
    setOutcome({ version: target, status: floor ? 'known' : 'failed', floor });
  }, [target, fetcher]);
  if (!target) return { status: 'none' as FloorStatus, floor: null, read };
  if (outcome?.version === target) return { status: outcome.status as FloorStatus, floor: outcome.floor, read };
  const recorded = cachedFloor(target);
  return { status: (recorded ? 'known' : 'unread') as FloorStatus, floor: recorded, read };
}
