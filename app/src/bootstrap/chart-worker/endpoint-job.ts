// The chart worker's third child: every endpoint's figures from one finished run's metric archive. Run as
// `node --max-old-space-size=64 endpoint-job.js <dir>`; it has no network, database or credential.
import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chartSampleOrdinals, encodeEndpointRows, encodeEndpointTotals } from '@beetle/contracts/api';
import { EndpointTally } from '@beetle/contracts/k6-live';
import {
  decodeHistoryRecord,
  HistoryRecords,
  HISTORY_DATA_VERSION,
  HISTORY_DECODED_BYTES,
  HISTORY_WINDOW_BYTES,
} from '@beetle/contracts/history-record';
import { captureMetricWindow } from '@beetle/contracts/metrics';
import type { EndpointRecording } from '../../ports/endpoint-chart.js';
import { ENDPOINT_DATA_FILE, ENDPOINT_FILE, EXIT_LIMIT, EXIT_MALFORMED } from './protocol.js';

/** What a recording may hold, as for the other reads of the archive. */
const MAXIMUM_WINDOWS = 3600;
/** The API's reply limit is 2 MiB; this leaves room for what goes around the windows. */
const MAXIMUM_BYTES = 1_900_000;
class TooLarge extends Error {}

type Sample = EndpointRecording['samples'][number];
type Line = { kind?: unknown; format?: unknown; version?: unknown; sequence?: unknown; window?: unknown };

/** The next window in order, counted into the totals. */
function sample(record: Line, before: readonly Sample[], tally: EndpointTally): Sample {
  const sequence = before.length + 1;
  if (record.kind !== 'window' || record.sequence !== sequence) throw new Error('window');
  if (before.length >= MAXIMUM_WINDOWS) throw new TooLarge();
  const { startTimeMs, endTimeMs, series } = captureMetricWindow(record.window);
  if (startTimeMs < (before.at(-1)?.endTimeMs ?? 0)) throw new Error('order');
  return { sequence, startTimeMs, endTimeMs, endpoints: encodeEndpointRows(tally.add(series)) };
}

/** The data file's records in order: the header, each window as stored (decision 093), the footer. */
async function* records(path: string): AsyncGenerator<Line> {
  const cut = new HistoryRecords(HISTORY_WINDOW_BYTES);
  let decoded = 0;
  for await (const chunk of createReadStream(path) as AsyncIterable<Uint8Array>) {
    for (let at = 0; at < chunk.length;) {
      const next = cut.take(chunk, at, HISTORY_WINDOW_BYTES);
      at += next.used;
      if (!next.record) continue;
      const read = await decodeHistoryRecord(next.record);
      decoded += read.decoded;
      if (decoded > HISTORY_DECODED_BYTES) throw new TooLarge();
      yield read.value as Line;
    }
  }
  if (cut.pending) throw new Error('record');
}

function header({ format, version }: Line): void {
  const known = version === 1 || version === HISTORY_DATA_VERSION;
  if (format !== 'beetle-k6-metric-windows' || !known) throw new Error('header');
}

async function scan(path: string): Promise<{ all: Sample[]; totals: string }> {
  const tally = new EndpointTally();
  const all: Sample[] = [];
  let first = true;
  let ended = false;
  for await (const record of records(path)) {
    if (ended) throw new Error('end');
    if (first) {
      header(record);
      first = false;
    } else if (record.kind === 'end') ended = true;
    else all.push(sample(record, all, tally));
  }
  if (!ended) throw new Error('end');
  return { all, totals: encodeEndpointTotals(tally.totals()) };
}

/** At most 900 windows, evenly spread with both ends; fewer if their text would not fit a reply. */
function recording({ all, totals }: { all: Sample[]; totals: string }): string {
  let samples = chartSampleOrdinals(all.length).map((ordinal) => all[ordinal - 1]!);
  for (;;) {
    const value: EndpointRecording = { windows: all.length, samples, totals };
    const text = JSON.stringify(value);
    if (Buffer.byteLength(text) <= MAXIMUM_BYTES) return text;
    if (samples.length < 4) throw new TooLarge();
    samples = samples.filter((_, index) => index % 2 === 0 || index === samples.length - 1);
  }
}

const directory = process.argv[2];
if (!directory) process.exit(EXIT_MALFORMED);
try {
  const text = recording(await scan(join(directory, ENDPOINT_DATA_FILE)));
  await writeFile(join(directory, ENDPOINT_FILE), text, { mode: 0o600 });
} catch (error) {
  process.exitCode = error instanceof TooLarge ? EXIT_LIMIT : EXIT_MALFORMED;
}
