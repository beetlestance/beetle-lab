import { expect, it } from 'vitest';
import { K6_LIVE_FAILED, K6_LIVE_REQUESTS, k6LiveSubset } from '@beetle/contracts/k6-live';
import type { SeriesTotal } from '@beetle/contracts/metrics';
import { projectWindow } from './project.js';

const source = (n: number) => ({ requests: Array.from({ length: n }, (_, i) => ({ id: `q${i}`, assertions: [] })) });
const requests = (request: string, sum: number): SeriesTotal => ({
  metric: 'http_reqs', kind: 'counter', scope: 'execute', tags: { phase: 'execute', request }, total: { kind: 'counter', sum },
});
const failed = (request: string, numerator: number, sampleCount: number): SeriesTotal => ({
  metric: 'http_req_failed', kind: 'rate', scope: 'execute', tags: { phase: 'execute', request },
  total: { kind: 'rate', numerator, sampleCount },
});
const window = (series: SeriesTotal[]) => ({ startTimeMs: 0, endTimeMs: 1000, series });

it('pools run totals over every execute request, including requests the display subset does not follow', () => {
  const subset = k6LiveSubset(source(8));
  const native = Array.from({ length: 8 }, (_, i) => [requests(`r${i}`, i + 1), failed(`r${i}`, i % 2, i + 1)]).flat();
  const prepare: SeriesTotal = { ...requests('r0', 100), tags: { phase: 'prepare', request: 'r0' } };
  const projected = projectWindow(window([...native, prepare]), subset);
  const total = projected.series.find((row) => row.metric === K6_LIVE_REQUESTS);
  const rate = projected.series.find((row) => row.metric === K6_LIVE_FAILED);
  expect(total?.total).toEqual({ kind: 'counter', sum: 36 });
  expect(rate?.total).toMatchObject({ kind: 'rate', numerator: 4, sampleCount: 36 });
});

it('omits totals for an empty window, when every endpoint is followed, and refuses a native virtual series', () => {
  const subset = k6LiveSubset(source(8));
  expect(projectWindow(window([]), subset).series.some((row) => row.metric === K6_LIVE_REQUESTS)).toBe(false);
  const followed = projectWindow(window([requests('r0', 3)]), k6LiveSubset(source(2)));
  expect(followed.series.some((row) => [K6_LIVE_REQUESTS, K6_LIVE_FAILED].includes(row.metric))).toBe(false);
  const forged: SeriesTotal = { ...requests('r0', 1), metric: K6_LIVE_REQUESTS, tags: { phase: 'execute' } };
  expect(() => projectWindow(window([forged]), subset)).toThrow('Derived live series');
  expect(() => projectWindow(window([failed('r0', 2, 1)]), subset)).toThrow();
});
