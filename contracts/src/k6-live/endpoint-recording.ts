import { encodeEndpointRows, encodeEndpointTotals } from '../api/endpoint-rows.js';
import type { LiveMetricHistorySample } from '../api/generated/types.js';
import { chartSampleOrdinals } from '../api/run-chart-history.js';
import type { SeriesTotal } from '../metrics/index.js';
import { EndpointTally } from './endpoints.js';

/** Every endpoint of one recorded run: rows of at most 900 windows, and totals over all of them. */
export interface EndpointRecording {
  readonly windows: number;
  readonly samples: readonly Omit<LiveMetricHistorySample, 'series'>[];
  readonly totals: string;
}
/** The recording an engine keeps beside a cut per-second history (decision 097): this JSON, gzipped. */
export const ENDPOINT_COPY = Object.freeze({ kind: 'endpoint-chart', file: 'endpoint-chart.json.gz' });
/** The API's reply limit is 2 MiB; this leaves room for what goes around the windows. */
export const ENDPOINT_RECORDING_BYTES = 1_900_000;
/** The reply's own limit: a day of seconds and the time around it. */
export const ENDPOINT_RECORDING_WINDOWS = 100_000;

/** As text, with at most 900 windows, evenly spread with both ends; fewer if they would not fit. Null: none fit. */
export function endpointRecordingText(all: EndpointRecording, maximumBytes = ENDPOINT_RECORDING_BYTES): string | null {
  let samples = chartSampleOrdinals(all.samples.length).map((ordinal) => all.samples[ordinal - 1]!);
  for (;;) {
    const text = JSON.stringify({ windows: all.windows, samples, totals: all.totals } satisfies EndpointRecording);
    // Rows, names and numbers are ASCII, so characters are bytes.
    if (text.length <= maximumBytes) return text;
    if (samples.length < 4) return null;
    samples = samples.filter((_, index) => index % 2 === 0 || index === samples.length - 1);
  }
}

/** Twice what a recording lists, so thinning leaves about that many. */
const HELD_WINDOWS = 1800;

/** Follows a run window by window in bounded memory: when full, every second window's rows go, never its counts. */
export class EndpointRecorder {
  private readonly tally = new EndpointTally();
  private samples: EndpointRecording['samples'][number][] = [];
  private last: EndpointRecording['samples'][number] | undefined;
  private windows = 0;
  private step = 1;
  add(window: { readonly startTimeMs: number; readonly endTimeMs: number; readonly series: readonly SeriesTotal[] }) {
    const endpoints = encodeEndpointRows(this.tally.add(window.series));
    const sequence = this.windows + 1;
    this.windows = sequence;
    this.last = { sequence, startTimeMs: window.startTimeMs, endTimeMs: window.endTimeMs, endpoints };
    if ((sequence - 1) % this.step !== 0) return;
    this.samples.push(this.last);
    if (this.samples.length < HELD_WINDOWS) return;
    this.samples = this.samples.filter((_, index) => index % 2 === 0);
    this.step *= 2;
  }
  recording(): EndpointRecording {
    const { samples, last, windows } = this;
    const whole = last && samples.at(-1)?.sequence !== last.sequence ? [...samples, last] : [...samples];
    return { windows, samples: whole, totals: encodeEndpointTotals(this.tally.totals()) };
  }
}
