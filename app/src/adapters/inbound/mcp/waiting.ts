/** How many calls of one token may hold a connection while they wait for a run or an export. */
const MAXIMUM_WAITING = 4;

/** Counts waiting calls by the token's digest, however the bearer scheme is written, so no token is kept. */
export function waitingCalls() {
  const held = new Map<string, number>();
  return async (authorization: string): Promise<() => (() => void) | undefined> => {
    const digest = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(authorization.replace(/^bearer +/i, '')),
    );
    const key = Buffer.from(digest).toString('base64');
    return () => {
      const count = held.get(key) ?? 0;
      if (count >= MAXIMUM_WAITING) return undefined;
      held.set(key, count + 1);
      return () => {
        const left = held.get(key)! - 1;
        if (left > 0) held.set(key, left);
        else held.delete(key);
      };
    };
  };
}
