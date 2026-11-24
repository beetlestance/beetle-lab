// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { targetMetricNames } from '@beetle/contracts/target-runtime';
import type { TargetMetricName, TargetRuntimeSample } from '@beetle/contracts/target-runtime';
import { TargetObservationChart } from './index.js';

afterEach(cleanup);

const metric: TargetMetricName = 'rss';
const emptyValues = Object.fromEntries(targetMetricNames.map(name => [name, null])) as Record<TargetMetricName, number | null>;
function sample(observedAt: string, value: number | null, options: Partial<TargetRuntimeSample> = {}): TargetRuntimeSample {
  return { observedAt, phase: 'during', status: 'ready', reason: null, values: {...emptyValues, [metric]: value}, ...options };
}
function chart(samples: readonly TargetRuntimeSample[]) {
  return render(<TargetObservationChart samples={samples} metric={metric} />);
}
function coordinates() {
  return [...document.querySelectorAll('line.target-observation-dot')].map(dot => [dot.getAttribute('x1'), dot.getAttribute('y1')]);
}
function assertFiniteCoordinates() {
  for (const node of document.querySelectorAll('svg [x1], svg [y1], svg [x2], svg [y2]')) {
    for (const name of ['x1', 'y1', 'x2', 'y2']) {
      const value = node.getAttribute(name);
      if (value !== null) expect(Number.isFinite(Number(value))).toBe(true);
    }
  }
  for (const path of document.querySelectorAll('path.target-observation-line')) {
    expect(path.getAttribute('d')).not.toMatch(/NaN|Infinity/);
  }
}

it('plots measured zero and breaks paths at null and unavailable readings', () => {
  chart([
    sample('2025-01-01T00:00:00.000Z', 0),
    sample('2025-01-01T00:00:01.000Z', null),
    sample('2025-01-01T00:00:02.000Z', 2),
    sample('2025-01-01T00:00:03.000Z', 3, {status: 'unavailable', reason: 'timeout'}),
  ]);
  expect(coordinates()).toEqual([['0', '194'], ['666.6666666666666', '6']]);
  expect([...document.querySelectorAll('path.target-observation-line')].map(path => path.getAttribute('d'))).toEqual(['M0,194', 'M666.6666666666666,6']);
  expect(document.querySelector('line.target-observation-dot title')).toHaveTextContent('2025-01-01T00:00:00.000Z · during · target-reported rss: 0');
  expect(document.querySelector('h3')).toHaveTextContent('Target-reported rss');
  assertFiniteCoordinates();
});

it('breaks paths when phase changes or observed time stops increasing', () => {
  chart([
    sample('2025-01-01T00:00:00.000Z', 1),
    sample('2025-01-01T00:00:01.000Z', 2),
    sample('2025-01-01T00:00:02.000Z', 3, {phase: 'after'}),
    sample('2025-01-01T00:00:01.500Z', 4, {phase: 'after'}),
    sample('2025-01-01T00:00:03.000Z', 5, {phase: 'after'}),
  ]);
  expect([...document.querySelectorAll('path.target-observation-line')].map(path => path.getAttribute('d'))).toEqual([
    'M0,156.4 L333.3333333333333,118.8', 'M666.6666666666666,81.2', 'M500,43.599999999999994 L1000,6',
  ]);
});

it('shows an explicit empty state for all missing readings without inventing zeros', () => {
  chart([sample('2025-01-01T00:00:00.000Z', null), sample('2025-01-01T00:00:01.000Z', null, {status: 'unavailable', reason: 'http'})]);
  expect(document.querySelector('[role="status"]')).toHaveTextContent('No readings available for this metric.');
  expect(document.querySelector('svg')).not.toBeInTheDocument();
  expect(document.querySelectorAll('.target-observation-dot')).toHaveLength(0);
});

it('keeps near-maximum finite readings within finite SVG coordinates', () => {
  chart([sample('2025-01-01T00:00:00.000Z', Number.MAX_VALUE / 2), sample('2025-01-01T00:00:01.000Z', Number.MAX_VALUE)]);
  expect(coordinates()).toEqual([['0', '100'], ['1000', '6']]);
  assertFiniteCoordinates();
});

it('keeps ordinary coordinates finite beside a leap-second timestamp and reports omitted points', () => {
  chart([sample('2016-12-31T23:59:59.000Z', 0), sample('2016-12-31T23:59:60.000Z', 100), sample('2017-01-01T00:00:01.000Z', 2)]);
  expect(document.querySelectorAll('.target-observation-dot')).toHaveLength(2); assertFiniteCoordinates();
  expect(document.querySelector('[role="status"]')).toHaveTextContent('cannot be plotted');
});
it('labels the scale minimum and maximum and keeps exact values in titles', () => {
  render(<TargetObservationChart metric={metric} unit="bytes" samples={[sample('2025-01-01T00:00:00.000Z', 54291712), sample('2025-01-01T00:00:01.000Z', 125472768)]} />);
  const max = document.querySelector('[data-edge="max"]')!;
  expect(max).toHaveTextContent('120 MiB'); expect(max).toHaveAttribute('title', '125,472,768 bytes');
  expect(document.querySelector('[data-edge="min"]')).toHaveTextContent('0 B');
  expect(document.querySelector('line.target-observation-dot title')).toHaveTextContent('target-reported rss: 54,291,712 bytes');
});
it('reports known values with no usable time coordinate without inventing a plot', () => {
  chart([sample('2016-12-31T23:59:60.000Z', 100)]);
  expect(document.querySelector('svg')).toBeNull(); expect(document.querySelector('[role="status"]')).toHaveTextContent('no plottable');
});
