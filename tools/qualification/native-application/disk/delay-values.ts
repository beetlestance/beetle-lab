import assert from 'node:assert/strict';

/** dm `delay` table: every read and write to the whole loop device waits `delayMs`. */
export function delayTable(sectors: string, loop: string, delayMs: number): string {
  assert.match(sectors, /^[1-9][0-9]*$/);
  assert.match(loop, /^\/dev\/loop[0-9]+$/);
  assert(Number.isSafeInteger(delayMs) && delayMs >= 1 && delayMs <= 100);
  return `0 ${sectors} delay ${loop} 0 ${delayMs}`;
}

/** Closed write-and-fsync latency summary in whole milliseconds. */
export function fsyncSummary(samples: readonly number[]) {
  assert(samples.length > 0 && samples.every((sample) => Number.isFinite(sample) && sample >= 0));
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (quantile: number) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.floor(quantile * sorted.length))]!);
  return { samples: sorted.length, p50Ms: at(0.5), maxMs: Math.round(sorted.at(-1)!) };
}

/**
 * Passed only when the device really was slow (an fsync waits for at least one delayed write)
 * and both unchanged Compose profiles exited 0 on it.
 */
export function profileVerdict(input: {
  delayMs: number;
  fsyncBefore: ReturnType<typeof fsyncSummary>;
  freshExit: number | null;
  upgradeExit: number | null;
}): 'passed' | 'failed' {
  const slow = input.fsyncBefore.p50Ms >= input.delayMs;
  return slow && input.freshExit === 0 && input.upgradeExit === 0 ? 'passed' : 'failed';
}

/** The Compose project a profile announced in its first `{"state":"started"}` line. */
export function startedProject(line: string): string | undefined {
  if (!line.startsWith('{"state":"started"')) return undefined;
  try {
    const row = JSON.parse(line) as { project?: unknown };
    return typeof row.project === 'string' && /^beetle-qual-[a-f0-9]{8}$/.test(row.project) ? row.project : undefined;
  } catch {
    return undefined;
  }
}
