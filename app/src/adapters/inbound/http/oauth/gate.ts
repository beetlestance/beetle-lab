/** Of the store's queue of 32, what callers without a credential may hold at once. */
const RUNNING = 4;
/** More than the API keeps connections open, so only callers who abandon their requests can fill it. */
const WAITING = 128;

export class GateFull extends Error {}

/**
 * The store's queue refuses once full, and it serves everyone. Lookups and rotations that anyone can ask for wait here
 * in turn instead, a few at a time, so a flood of them leaves room for other work.
 */
export function gate(): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (running < RUNNING) running += 1;
    else if (waiting.length < WAITING) await new Promise<void>((resume) => waiting.push(resume));
    else throw new GateFull();
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}
