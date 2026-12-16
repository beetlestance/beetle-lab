import { describe, expect, it } from 'vitest';
import { plotSeries, resolveSelection, selectionLimit, selectionTitle, seriesOptions, toggleSeries } from './series.js';
import type { MetricChartPoint } from './types.js';

const point = (t: number, extra: Partial<MetricChartPoint> = {}): MetricChartPoint => ({
  t,
  gapBefore: false,
  rps: 10,
  p50: 20,
  p95: 40,
  p99: 80,
  failedPerSecond: 1,
  vus: 5,
  vusMax: 8,
  ...extra,
});
const endpoint = (label: string, p95: number | null) => ({ label, name: `GET /${label}`, rps: 4, p95, failed: 0 });
const keys = (options: readonly { key: string }[]) => options.map((option) => option.key);

describe('series options', () => {
  it('offers only fields the source carries; recorded history has no checks or endpoints', () => {
    const recorded = seriesOptions([point(0, { failedRatio: 0.1 })]);
    expect(keys(recorded)).toEqual(['p50', 'p95', 'p99', 'rps', 'failedPerSecond', 'failedRatio', 'vus', 'vusMax']);
    expect(keys(seriesOptions([point(0)]))).not.toContain('failedRatio');
  });

  it('adds live endpoint series by first appearance and keeps missing windows explicit', () => {
    const points = [
      point(0, { checksRatio: 1, endpoints: [endpoint('r0', 30)] }),
      point(1000, { checksRatio: 1, endpoints: [endpoint('r1', 50)] }),
    ];
    const options = seriesOptions(points, true);
    expect(keys(options)).toContain('checksRatio');
    expect(keys(options).filter((key) => key.startsWith('endpoint:'))).toEqual([
      'endpoint:r0:p95',
      'endpoint:r0:rps',
      'endpoint:r0:failed',
      'endpoint:r1:p95',
      'endpoint:r1:rps',
      'endpoint:r1:failed',
    ]);
    const r1 = options.find((option) => option.key === 'endpoint:r1:p95')!;
    expect(r1.label).toBe('GET /r1 p95');
    expect(r1.values(points)).toEqual([null, 50]);
    expect(options.find((option) => option.key === 'p95')!.legend).toBe('p95, slowest endpoint');
  });
});

describe('selection', () => {
  const options = seriesOptions([point(0, { failedRatio: 0 })]);
  const pick = (...wanted: string[]) => resolveSelection(wanted, options);

  it('falls back to p95 when nothing chosen is available and never mixes units', () => {
    expect(keys(pick('endpoint:gone:p95'))).toEqual(['p95']);
    expect(keys(pick('p50', 'rps', 'p99'))).toEqual(['p50', 'p99']);
    expect(resolveSelection([], [])).toEqual([]);
  });

  it('adds same-unit series up to four, replaces on another unit and keeps the last one', () => {
    const rps = options.find((option) => option.key === 'rps')!;
    const p99 = options.find((option) => option.key === 'p99')!;
    expect(toggleSeries(pick('p95'), p99)).toEqual(['p95', 'p99']);
    expect(toggleSeries(pick('p95', 'p99'), rps)).toEqual(['rps']);
    expect(
      toggleSeries(
        pick('p95'),
        options.find((option) => option.key === 'p95')!,
      ),
    ).toEqual(['p95']);
    expect(toggleSeries(pick('p95', 'p99'), p99)).toEqual(['p95']);
    const many = seriesOptions([point(0, { endpoints: [endpoint('a', 1), endpoint('b', 2)] })]);
    const full = resolveSelection(['p50', 'p95', 'p99', 'endpoint:a:p95'], many);
    expect(
      toggleSeries(
        full,
        many.find((option) => option.key === 'endpoint:b:p95')!,
      ),
    ).toHaveLength(4);
  });

  it('plots one shaded series or several distinct lines, titles and limits the selection', () => {
    expect(plotSeries(pick('p95'), [point(0)])).toMatchObject([
      { key: 'p95', tone: 'amber', area: true, values: [40] },
    ]);
    const several = plotSeries(pick('vus', 'vusMax'), [point(0)]);
    expect(several.map((series) => [series.tone, series.area, series.dashed])).toEqual([
      ['amber', false, undefined],
      ['info', false, true],
    ]);
    expect(selectionTitle(pick('p95'))).toBe('p95 latency');
    expect(selectionTitle(pick('p50', 'p95'))).toBe('Latency');
    expect(selectionLimit(pick('p50', 'p95'), 250)).toEqual({ value: 250, label: 'Limit 250 ms' });
    expect(selectionLimit(pick('p99'), 250)).toBeUndefined();
    expect(selectionLimit(pick('p95'), null)).toBeUndefined();
  });
});
