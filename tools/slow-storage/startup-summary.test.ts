import { expect, it } from 'vitest';
import { markdown, OVERHEAD_LIMIT_MS, startupRow, summarize } from './startup-summary.js';
import type { StartupRow } from './startup-summary.js';

// Each start is fully explained by its injected waits: one delayed fsync per `delay` of duration.
const rows = (delay: number, freshMs: number): StartupRow[] =>
  (['metadata', 'journal'] as const).flatMap((store) =>
    (['fresh', 'upgrade'] as const).map((start) => {
      const ms = store === 'metadata' && start === 'fresh' ? freshMs : 1000;
      return { store, start, fsyncDelayMs: delay, ms, delayedSyncs: Math.max(1, Math.floor(ms / delay)) };
    }),
  );

it('summarises four delayed starts per requested delay', () => {
  const summary = summarize([...rows(200, 8000), ...rows(1000, 40000)], [200, 1000]);
  expect(summary['1000']!['metadata-fresh']).toEqual({ ms: 40000, delayedSyncs: 40 });
  expect(markdown(summary)).toContain('| 1000 ms | metadata | fresh | 40.0 s | 40 |');
});
it('refuses a missing, duplicated or undelayed start', () => {
  expect(() => summarize(rows(200, 8000).slice(1), [200])).toThrow();
  expect(() => summarize([...rows(200, 8000), rows(200, 8000)[0]!], [200])).toThrow();
  expect(() =>
    summarize(
      rows(200, 8000).map((row) => ({ ...row, delayedSyncs: 0 })),
      [200],
    ),
  ).toThrow();
  expect(() => summarize(rows(200, 8000), [200, 1000])).toThrow();
});
it('requires the 1 s fresh metadata start to outlast the old fixed 5 s total', () => {
  expect(() => summarize(rows(1000, 4000), [1000])).toThrow();
  expect(summarize(rows(200, 4000), [200])['200']!['metadata-fresh']!.ms).toBe(4000);
});
it('refuses a start that its injected waits do not explain', () => {
  // The Journal upgrade's one delayed fsync at 1 s explains 1 s of its duration.
  const slowUpgrade = (ms: number) =>
    rows(1000, 40000).map((row) => (row.store === 'journal' && row.start === 'upgrade' ? { ...row, ms } : row));
  expect(summarize(slowUpgrade(1000 + OVERHEAD_LIMIT_MS), [1000])['1000']!['journal-upgrade']!.ms).toBe(11000);
  expect(() => summarize(slowUpgrade(1001 + OVERHEAD_LIMIT_MS), [1000])).toThrow(/beyond its injected waits/);
});
it('accepts only closed rows', () => {
  expect(() =>
    startupRow({ store: 'metadata', start: 'fresh', fsyncDelayMs: 1, ms: 1, delayedSyncs: 1, extra: 1 }),
  ).toThrow();
  expect(() => startupRow({ store: 'other', start: 'fresh', fsyncDelayMs: 1, ms: 1, delayedSyncs: 1 })).toThrow();
  expect(() => startupRow({ store: 'journal', start: 'fresh', fsyncDelayMs: -1, ms: 1, delayedSyncs: 1 })).toThrow();
});
