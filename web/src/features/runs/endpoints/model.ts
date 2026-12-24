import type { EndpointFigures, EndpointTotal } from '@beetle/contracts/api';
import type { PlanRequest } from '../live/plan.js';

export interface EndpointWindow {
  /** Milliseconds from the run's start. */
  readonly t: number;
  readonly gapBefore: boolean;
  readonly rows: readonly EndpointFigures[];
}
export interface EndpointData {
  readonly windows: readonly EndpointWindow[];
  readonly totals: readonly EndpointTotal[];
  /** The time the totals cover, for requests a second; null when unknown. */
  readonly seconds: number | null;
  /** Said above the figures when they do not, or may not, cover the whole run. */
  readonly notice?: string;
  /** A history that ended before the run did: everything here stops at `at`, and the run at `until`. */
  readonly cut?: { readonly at: number; readonly until: number };
}

export const MEASURES = [
  { value: 'p50', label: 'p50' },
  { value: 'p95', label: 'p95' },
  { value: 'p99', label: 'p99' },
  { value: 'rps', label: 'Requests a second' },
  { value: 'failed', label: 'Failures' },
] as const;
export type Measure = (typeof MEASURES)[number]['value'];

export interface EndpointRow {
  readonly index: number;
  readonly name: string;
  readonly requests: number;
  readonly rps: number | null;
  readonly p50: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  readonly worst: number | null;
  readonly failed: number | null;
}
export type SortKey = Exclude<keyof EndpointRow, 'index'>;
export interface Sort {
  readonly key: SortKey;
  readonly descending: boolean;
}
export const SLOWEST_FIRST: Sort = { key: 'p95', descending: true };
/** Tooltip rows: the highest values at the pointer. The line pointed at is always one of them. */
export const TIP_ROWS = 8;

/** Method and path; a request name is added only where two requests share them. */
export function endpointNames(requests: readonly PlanRequest[]): Map<number, string> {
  const plain = requests.map((request) => `${request.method} ${request.path}`);
  return new Map(
    requests.map((request, at) => {
      const shared = plain.filter((name) => name === plain[at]).length > 1;
      return [Number(request.label.slice(1)), shared ? `${plain[at]} (${request.name})` : plain[at]!];
    }),
  );
}

/** Every endpoint of the suite, also those not called yet. */
export function endpointRows(data: EndpointData, names: ReadonlyMap<number, string>): EndpointRow[] {
  const totals = new Map(data.totals.map((row) => [row.index, row]));
  const indexes = [...new Set([...names.keys(), ...totals.keys()])].sort((a, b) => a - b);
  return indexes.map((index) => endpointRow(index, names.get(index) ?? `r${index}`, totals.get(index), data.seconds));
}

function endpointRow(
  index: number,
  name: string,
  total: EndpointData['totals'][number] | undefined,
  seconds: number | null,
): EndpointRow {
  if (!total) {
    const none = { p50: null, p95: null, p99: null, worst: null, failed: null };
    return { index, name, requests: 0, rps: seconds ? 0 : null, ...none };
  }
  const { requests, failures, p50, p95, p99, worstP95 } = total;
  const rps = seconds ? requests / seconds : null;
  return { index, name, requests, rps, p50, p95, p99, worst: worstP95, failed: requests ? failures / requests : null };
}

/** Unknown figures sort last either way; ties keep the suite's order. */
export function sortRows(rows: readonly EndpointRow[], { key, descending }: Sort): EndpointRow[] {
  return [...rows].sort((a, b) => {
    const left = a[key];
    const right = b[key];
    if (left === right) return a.index - b.index;
    if (left === null) return 1;
    if (right === null) return -1;
    const order = typeof left === 'string' ? left.localeCompare(right as string) : left - (right as number);
    return (descending ? -order : order) || a.index - b.index;
  });
}

/** The chosen endpoint alone, otherwise every endpoint with requests; the slowest come last, so they lie on top. */
export function drawnEndpoints(rows: readonly EndpointRow[], chosen: number | null): number[] {
  if (chosen !== null) return [chosen];
  return sortRows(rows, SLOWEST_FIRST)
    .filter((row) => row.requests > 0)
    .map((row) => row.index)
    .reverse();
}

/** One window's value; a window without requests has none, so the line breaks. */
export function windowValue(row: EndpointFigures | undefined, measure: Measure): number | null {
  if (!row?.requests) return null;
  if (measure === 'rps') return row.requests;
  if (measure === 'failed') return row.failures / row.requests;
  return row[measure];
}

export function lineValues(windows: readonly EndpointWindow[], index: number, measure: Measure): (number | null)[] {
  return windows.map((window) =>
    windowValue(
      window.rows.find((row) => row.index === index),
      measure,
    ),
  );
}

/** Colour and dash belong to the endpoint's place in the suite, so they never change with its rank. */
export const lineStyle = (index: number) => ({
  stroke: `var(--endpoint-${(index % 8) + 1})`,
  strokeDasharray: [undefined, '7 3', '2 3'][Math.floor(index / 8) % 3],
});
