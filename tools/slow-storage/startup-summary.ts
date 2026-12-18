import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Closed summary of the injected-latency startup lane (decision 041). Each row is one measured
 * start written by app/test/storage/slow-startup.test.ts or agent/test/journal/slow-startup.test.ts.
 */
export interface StartupRow {
  readonly store: 'metadata' | 'journal';
  readonly start: 'fresh' | 'upgrade';
  readonly fsyncDelayMs: number;
  readonly ms: number;
  readonly delayedSyncs: number;
}
const stores = ['metadata', 'journal'] as const;
const starts = ['fresh', 'upgrade'] as const;
/** A fixed total limit that progress-based startup replaced (decision 041). */
const FIXED_LIMIT_MS = 5000;
/**
 * The most a start may take beyond its injected waits (delayed fsyncs x delay). Hosted runs spend
 * under 1 s on work, real fsyncs and worker start-up; anything near this ceiling is a hidden wait,
 * retry or restart loop that the delay does not explain.
 */
export const OVERHEAD_LIMIT_MS = 10_000;

export function startupRow(input: unknown): StartupRow {
  assert(input !== null && typeof input === 'object' && !Array.isArray(input));
  const row = input as Record<string, unknown>;
  assert.deepEqual(Object.keys(row).sort(), ['delayedSyncs', 'fsyncDelayMs', 'ms', 'start', 'store']);
  assert(stores.includes(row.store as StartupRow['store']) && starts.includes(row.start as StartupRow['start']));
  for (const key of ['fsyncDelayMs', 'ms', 'delayedSyncs'] as const)
    assert(Number.isSafeInteger(row[key]) && (row[key] as number) >= 0, `invalid ${key}`);
  return row as unknown as StartupRow;
}

/**
 * Every requested delay has exactly one fresh and one upgrade start of each store; each start
 * really was delayed (the shim saw its fsyncs) and took at most OVERHEAD_LIMIT_MS beyond its
 * injected waits; and at the largest delay, of at least 1 s, the
 * fresh metadata start took longer than the old fixed 5 s total, so only progress renewal let
 * it succeed. Returns the rows by delay, in milliseconds.
 */
export function summarize(rows: readonly StartupRow[], delays: readonly number[]) {
  assert(delays.length > 0 && delays.every((delay) => Number.isSafeInteger(delay) && delay > 0));
  const summary: Record<string, Record<string, { ms: number; delayedSyncs: number }>> = {};
  for (const delay of delays) {
    const own = rows.filter((row) => row.fsyncDelayMs === delay);
    assert.equal(own.length, stores.length * starts.length, `expected four starts at ${delay} ms`);
    const byStart: Record<string, { ms: number; delayedSyncs: number }> = {};
    for (const row of own) {
      const key = `${row.store}-${row.start}`;
      assert(!(key in byStart), `duplicate ${key} at ${delay} ms`);
      assert(row.delayedSyncs > 0, `${key} at ${delay} ms was not delayed`);
      const overhead = row.ms - row.delayedSyncs * delay;
      assert(overhead <= OVERHEAD_LIMIT_MS, `${key} at ${delay} ms took ${overhead} ms beyond its injected waits`);
      byStart[key] = { ms: row.ms, delayedSyncs: row.delayedSyncs };
    }
    summary[String(delay)] = byStart;
  }
  const largest = Math.max(...delays);
  if (largest >= 1000)
    assert(summary[String(largest)]!['metadata-fresh']!.ms > FIXED_LIMIT_MS, 'fresh start did not outlast a 5 s total');
  assert.equal(rows.length, delays.length * stores.length * starts.length, 'unexpected extra rows');
  return summary;
}

export function markdown(summary: ReturnType<typeof summarize>): string {
  const lines = ['| fsync delay | Store | Start | Duration | Delayed fsyncs |', '| --- | --- | --- | --- | --- |'];
  for (const [delay, byStart] of Object.entries(summary))
    for (const [key, row] of Object.entries(byStart)) {
      const [store, start] = key.split('-');
      lines.push(`| ${delay} ms | ${store} | ${start} | ${(row.ms / 1000).toFixed(1)} s | ${row.delayedSyncs} |`);
    }
  return lines.join('\n') + '\n';
}

function main() {
  const [input, output, delayText, extra] = process.argv.slice(2);
  assert(input && output && isAbsolute(input) && isAbsolute(output) && delayText && !extra);
  const delays = delayText.split(/\s+/).filter(Boolean).map(Number);
  const text = readFileSync(input, 'utf8');
  assert(text.length <= 65536);
  const rows = text
    .split('\n')
    .filter(Boolean)
    .map((line) => startupRow(JSON.parse(line)));
  const summary = summarize(rows, delays);
  writeFileSync(output, JSON.stringify({ delaysMs: delays, startsMs: summary }, null, 2) + '\n', { mode: 0o600 });
  const table = markdown(summary);
  process.stdout.write(table);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Injected-latency startup\n\n${table}`);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
