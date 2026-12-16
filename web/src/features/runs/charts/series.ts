import type { ChartSeries, SeriesTone } from '../live/LiveChart.js';
import { ms, percent, reading, whole } from '../live/format.js';
import type { EndpointValues, MetricChartPoint } from './types.js';

/**
 * Series a whole-run chart can plot, built only from values the caller already
 * holds (live windows or recorded chart history). One chart shares one y axis,
 * so a selection never mixes units. No reads, interpolation or accumulation here.
 */
export type SeriesUnit = 'latency' | 'perSecond' | 'share' | 'users';
export interface SeriesOption {
  readonly key: string;
  /** Picker and heading label, e.g. "p95 latency". */
  readonly label: string;
  /** Short legend label, e.g. "p95". */
  readonly legend: string;
  readonly unit: SeriesUnit;
  readonly dashed?: boolean;
  readonly values: (points: readonly MetricChartPoint[]) => (number | null)[];
}

export const SERIES_LIMIT = 4;
export const DEFAULT_SERIES = 'p95';
const ENDPOINT_LIMIT = 8;
const TONES: readonly SeriesTone[] = ['amber', 'info', 'violet', 'ink'];

export const UNIT_GROUPS: readonly { readonly unit: SeriesUnit; readonly label: string }[] = [
  { unit: 'latency', label: 'Latency' },
  { unit: 'perSecond', label: 'Requests a second' },
  { unit: 'share', label: 'Shares' },
  { unit: 'users', label: 'Virtual users' },
];

export const UNIT_FORMAT: Record<SeriesUnit, (value: number) => string> = {
  latency: ms,
  perSecond: reading,
  share: percent,
  users: whole,
};

type Field = 'rps' | 'p50' | 'p95' | 'p99' | 'failedPerSecond' | 'vus' | 'vusMax' | 'failedRatio' | 'checksRatio';

const field = (key: Field, label: string, legend: string, unit: SeriesUnit, dashed = false): SeriesOption => ({
  key,
  label,
  legend,
  unit,
  ...(dashed ? { dashed } : {}),
  values: (points) => points.map((point) => point[key] ?? null),
});

/** Run-total series; the optional fields appear only when some point carries them. */
function totalOptions(points: readonly MetricChartPoint[], slowest: boolean): SeriesOption[] {
  const suffix = slowest ? ', slowest endpoint' : '';
  const options = [
    field('p50', 'p50 latency', `p50${suffix}`, 'latency'),
    field('p95', 'p95 latency', `p95${suffix}`, 'latency'),
    field('p99', 'p99 latency', `p99${suffix}`, 'latency'),
    field('rps', 'Requests a second', 'requests a second', 'perSecond'),
    field('failedPerSecond', 'Failed requests a second', 'failed a second', 'perSecond'),
    field('failedRatio', 'Failed requests', 'failed', 'share'),
    field('checksRatio', 'Checks passing', 'checks passing', 'share'),
    field('vus', 'Busy virtual users', 'busy', 'users'),
    field('vusMax', 'Allocated virtual users', 'allocated', 'users', true),
  ];
  const optional = new Set<string>(['failedRatio', 'checksRatio']);
  return options.filter(
    (option) => !optional.has(option.key) || points.some((point) => point[option.key as Field] !== undefined),
  );
}

function endpointNames(points: readonly MetricChartPoint[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const point of points)
    for (const row of point.endpoints ?? [])
      if (names.size < ENDPOINT_LIMIT && !names.has(row.label)) names.set(row.label, row.name);
  return names;
}

const endpointValue = (point: MetricChartPoint, label: string, key: 'rps' | 'p95' | 'failed') =>
  point.endpoints?.find((row: EndpointValues) => row.label === label)?.[key] ?? null;

function endpointOptions(points: readonly MetricChartPoint[]): SeriesOption[] {
  const kinds = [
    { key: 'p95', suffix: 'p95', unit: 'latency' },
    { key: 'rps', suffix: 'requests a second', unit: 'perSecond' },
    { key: 'failed', suffix: 'failed', unit: 'share' },
  ] as const;
  return [...endpointNames(points)].flatMap(([label, name]) =>
    kinds.map(({ key, suffix, unit }) => ({
      key: `endpoint:${label}:${key}`,
      label: `${name} ${suffix}`,
      legend: `${name} ${suffix}`,
      unit,
      values: (rows: readonly MetricChartPoint[]) => rows.map((point) => endpointValue(point, label, key)),
    })),
  );
}

export function seriesOptions(points: readonly MetricChartPoint[], slowest = false): SeriesOption[] {
  return [...totalOptions(points, slowest), ...endpointOptions(points)];
}

/** Keeps only available keys of one unit; an empty result falls back to p95 or the first option. */
export function resolveSelection(selection: readonly string[], options: readonly SeriesOption[]): SeriesOption[] {
  const byKey = new Map(options.map((option) => [option.key, option]));
  const chosen = selection.map((key) => byKey.get(key)).filter((option): option is SeriesOption => !!option);
  const unit = chosen[0]?.unit;
  const kept = chosen.filter((option) => option.unit === unit).slice(0, SERIES_LIMIT);
  if (kept.length) return kept;
  const fallback = byKey.get(DEFAULT_SERIES) ?? options[0];
  return fallback ? [fallback] : [];
}

/** Another unit replaces the selection; the last series stays; at most SERIES_LIMIT. */
export function toggleSeries(selected: readonly SeriesOption[], option: SeriesOption): string[] {
  const keys = selected.map((item) => item.key);
  if (keys.includes(option.key)) return keys.length > 1 ? keys.filter((key) => key !== option.key) : keys;
  if (selected[0]?.unit !== option.unit) return [option.key];
  return keys.length >= SERIES_LIMIT ? keys : [...keys, option.key];
}

export function plotSeries(selected: readonly SeriesOption[], points: readonly MetricChartPoint[]): ChartSeries[] {
  return selected.map((option, index) => ({
    key: option.key,
    label: option.legend,
    tone: TONES[index % TONES.length]!,
    area: selected.length === 1,
    dashed: option.dashed,
    values: option.values(points),
  }));
}

/** Heading text: one series names itself; several name their shared unit. */
export function selectionTitle(selected: readonly SeriesOption[]): string {
  if (selected.length === 1) return selected[0]!.label;
  const unit = selected[0]?.unit;
  return UNIT_GROUPS.find((group) => group.unit === unit)?.label ?? 'Series';
}

export const selectionFormat = (selected: readonly SeriesOption[]) => UNIT_FORMAT[selected[0]?.unit ?? 'latency'];
export const onlyP95 = (selected: readonly SeriesOption[]) =>
  selected.length === 1 && selected[0]!.key === DEFAULT_SERIES;

/** The p95 boundary shows whenever run-total p95 is plotted; it never changes a verdict. */
export function selectionLimit(selected: readonly SeriesOption[], p95Limit: number | null) {
  return p95Limit !== null && selected.some((option) => option.key === DEFAULT_SERIES)
    ? { value: p95Limit, label: `Limit ${ms(p95Limit)}` }
    : undefined;
}
