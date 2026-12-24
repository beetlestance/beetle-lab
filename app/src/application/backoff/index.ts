/**
 * Decision 078: what one attempt or one agent did wrong holds back that attempt or agent only.
 * In memory and bounded: a new start tries everything again.
 */
const LIMIT = 4096;
const FIRST_MS = 1000;
const MAX_MS = 60_000;

export class Backoff {
  private readonly entries = new Map<string, { until: number; delay: number }>();
  waiting(key: string): boolean {
    return performance.now() < (this.entries.get(key)?.until ?? 0);
  }
  /** Waits 1 s, doubling to 60 s for as long as the key keeps failing. Returns the wait. */
  failed(key: string): number {
    const last = this.entries.get(key)?.delay ?? 0;
    const delay = last === 0 ? FIRST_MS : Math.min(MAX_MS, last * 2);
    this.set(key, delay, delay);
    return delay;
  }
  /** A fixed wait that does not count as a failure. */
  hold(key: string, ms: number): void {
    this.set(key, ms, this.entries.get(key)?.delay ?? 0);
  }
  succeeded(key: string): void {
    this.entries.delete(key);
  }
  private set(key: string, ms: number, delay: number): void {
    this.entries.delete(key);
    this.entries.set(key, { until: performance.now() + ms, delay });
    if (this.entries.size > LIMIT) this.entries.delete(this.entries.keys().next().value!);
  }
}

/** A refusal that goes on is written again only this often. */
const REPEAT_MS = 10 * 60_000;
const logged = new Map<string, { at: number; repeats: number }>();

/** How many lines were left out since the last one for this refusal, or null to leave this one out too. */
function leftOut(key: string): number | null {
  const last = logged.get(key);
  const now = performance.now();
  if (last && now - last.at < REPEAT_MS) {
    last.repeats += 1;
    return null;
  }
  logged.delete(key);
  logged.set(key, { at: now, repeats: 0 });
  if (logged.size > LIMIT) logged.delete(logged.keys().next().value!);
  return last?.repeats ?? 0;
}

/**
 * A backend log line for a fault that can recur. The first one for a key is written at once; its
 * repeats are counted into a later line. The line holds fixed names and closed codes only.
 */
export function logRepeated(key: string, line: Record<string, unknown>): void {
  const repeats = leftOut(key);
  if (repeats === null) return;
  const counted = repeats > 0 ? { repeats } : {};
  process.stderr.write(`${JSON.stringify({ ...line, ...counted })}\n`);
}

/**
 * A refusal in the log: the lane, what it concerned and a closed code, never a peer's text. The first
 * one for a lane, subject and code is written at once; its repeats are counted into a later line.
 */
export function logRefusal(lane: string, subject: Record<string, string>, error: unknown, retryMs: number): void {
  const code = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  const line = { component: 'backend', event: 'agent_item_refused', lane, ...subject };
  const known = typeof code === 'string' ? code.slice(0, 64) : 'invalid_reply';
  logRepeated(JSON.stringify([lane, subject, known]), { ...line, code: known, retryMs });
}
