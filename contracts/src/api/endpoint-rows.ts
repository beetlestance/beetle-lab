/**
 * The compact endpoint part (docs/plans/active/endpoint-chart.md): one string of `;`-separated rows, so a
 * window of 64 endpoints is one JSON value in the live frame and in the histories built from it.
 * A window row is `index,requests,failures,p50,p95,p99`; a total row adds `,worstP95`. Percentiles are
 * histogram estimates in milliseconds, empty when unknown. An endpoint with no requests has no row.
 */
export interface EndpointFigures {
  /** The request's position in the suite: `r<index>` in the metric catalogue. */
  readonly index: number;
  readonly requests: number;
  readonly failures: number;
  readonly p50: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
}
export interface EndpointTotal extends EndpointFigures {
  /** The highest p95 of any one window. */
  readonly worstP95: number | null;
}
/** The most requests a suite may have. */
export const ENDPOINT_MAXIMUM = 64;
/** 64 rows of the longest numbers stay under this. */
export const ENDPOINT_TEXT_BYTES = 8192;

const decimal = (value: number | null) => (value === null ? '' : String(Math.round(value * 1000) / 1000));
const head = (row: EndpointFigures) =>
  `${row.index},${row.requests},${row.failures},${decimal(row.p50)},${decimal(row.p95)},${decimal(row.p99)}`;

export function encodeEndpointRows(rows: readonly EndpointFigures[]): string {
  return rows.map(head).join(';');
}
export function encodeEndpointTotals(rows: readonly EndpointTotal[]): string {
  return rows.map((row) => `${head(row)},${decimal(row.worstP95)}`).join(';');
}

const count = /^(0|[1-9][0-9]{0,15})$/;
const estimate = /^([0-9]{1,16}(\.[0-9]{1,3})?|[0-9](\.[0-9]+)?e\+[0-9]{1,3})$/;
function reject(): never {
  throw new Error('Invalid endpoint rows');
}
function whole(text: string): number {
  const value = count.test(text) ? Number(text) : reject();
  return Number.isSafeInteger(value) ? value : reject();
}
const figure = (text: string): number | null => (text === '' ? null : estimate.test(text) ? Number(text) : reject());

function rows(text: string, fields: number): string[][] {
  if (typeof text !== 'string' || text.length > ENDPOINT_TEXT_BYTES) return reject();
  if (text === '') return [];
  let previous = -1;
  return text.split(';').map((row) => {
    const values = row.split(',');
    const index = values.length === fields ? whole(values[0]!) : reject();
    if (index <= previous || index >= ENDPOINT_MAXIMUM) reject();
    previous = index;
    return values;
  });
}
function parsed(values: readonly string[]): EndpointFigures {
  return {
    index: Number(values[0]),
    requests: whole(values[1]!),
    failures: whole(values[2]!),
    p50: figure(values[3]!),
    p95: figure(values[4]!),
    p99: figure(values[5]!),
  };
}
export function decodeEndpointRows(text: string): EndpointFigures[] {
  return rows(text, 6).map(parsed);
}
export function decodeEndpointTotals(text: string): EndpointTotal[] {
  return rows(text, 7).map((values) => ({ ...parsed(values), worstP95: figure(values[6]!) }));
}
