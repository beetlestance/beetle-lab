/**
 * Writes one synthetic stopped k6 output root near the stopped-history bounds: metric windows and
 * index NDJSON, plus both checkpoint slots (newest = every window, older = one window fewer), exactly
 * as the engine leaves them. Streams to disk so the generator never holds the archive in memory.
 *
 *   node archive.mjs <directory> <shape>
 *
 * <directory>/archive is the output root (0700, files 0600); <directory>/meta.json carries the approval
 * the measurement needs. Shapes are listed in `shapes`.
 */
import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { encodeK6HistoryCheckpoint, K6_HISTORY_CHECKPOINT_NAMES } from '@beetle/contracts/k6-live';
import type { K6LiveApproval } from '@beetle/contracts/k6-live';
import { liveMetricSubsetText } from '@beetle/contracts/api';
import type { LiveMetricArchivePrefix } from '@beetle/contracts/api';
import { DurationHistogram } from '@beetle/contracts/metrics';

const MiB = 1024 * 1024;
const ARCHIVE_BYTES = 256 * MiB;
const SLOT_ALLOWANCE = 2 * 4096;
/** Leaves room under the admitted cap so the newest slot still `fits` (data + index + slots <= cap). */
const SLACK = 64 * 1024;

interface Shape {
  /** Series per window (20 selected, the subset maximum; the rest excluded), or sized to `row`. */
  readonly series?: number;
  /** Largest window record to aim for when `series` is unset. */
  readonly row?: (headers: number) => number;
  /** Fixed window count, or undefined to fill the byte target. */
  readonly windows?: number;
  readonly bytes: number;
}
const INDEX_ROW = 110;
export const shapes: Record<string, Shape> = {
  /** Like the release profile: 8 MiB so every run fits the stock 128 MiB pool. */
  short: { series: 24, bytes: 8 * MiB },
  /** The window cap (65536) with ~4 KiB windows: the most records and index rows at 256 MiB. */
  'max-windows': {
    windows: 65536,
    row: (headers) => Math.floor((ARCHIVE_BYTES - SLOT_ALLOWANCE - SLACK - headers) / 65536) - INDEX_ROW,
    bytes: ARCHIVE_BYTES - SLOT_ALLOWANCE - SLACK,
  },
  /** Records just under the 1 MiB record bound (at most 4096 series, the window maximum), filling 256 MiB. */
  'max-record': { row: () => MiB - 4096, bytes: ARCHIVE_BYTES - SLOT_ALLOWANCE - SLACK },
};

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const scope = { organizationId: id(1), workspaceId: id(2), attemptId: id(3), generation: 1 };
const kinds = ['trend', 'counter', 'rate', 'gauge'] as const;
const metricOf = { trend: 'http_req_duration', counter: 'http_reqs', rate: 'http_req_failed', gauge: 'vus' };

function trends(): object[] {
  return Array.from({ length: 8 }, (_, variant) => {
    const histogram = new DurationHistogram();
    let sum = 0;
    let min = Number.POSITIVE_INFINITY;
    let max = 0;
    for (let i = 1; i <= 400; i++) {
      const value = Math.round((1 + variant + ((i * 7919) % 997) * 0.37 + (i % 13) * (i % 13) * 2.1) * 1000) / 1000;
      histogram.record(value);
      sum += value;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    return { kind: 'trend', count: 400, sum, min, max, mean: sum / 400, distribution: histogram.snapshot() };
  });
}

function selection(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const kind = kinds[index % 4]!;
    return { ordinal: index, metric: metricOf[kind], kind, scope: 'execute' as const, tags: tags(index) };
  });
}
const tags = (index: number) => ({ phase: 'execute' as const, request: `r${index}` });

function window(sequence: number, series: number, trendTotals: object[]) {
  const startTimeMs = (sequence - 1) * 1000;
  const rows = Array.from({ length: series }, (_, index) => {
    const kind = kinds[index % 4]!;
    const total =
      kind === 'trend'
        ? trendTotals[(sequence + index) % trendTotals.length]
        : kind === 'counter'
          ? { kind, sum: sequence * 31 + index }
          : kind === 'rate'
            ? { kind, numerator: index % 7, sampleCount: 40 + (sequence % 17) }
            : { kind, latest: 50, sourceTimeMs: startTimeMs + 500, min: 10, max: 60 };
    return { metric: metricOf[kind], kind, scope: 'execute', tags: tags(index), total };
  });
  return { startTimeMs, endTimeMs: startTimeMs + 1000, series: rows };
}

interface Lane {
  readonly fd: number;
  readonly hash: Hash;
  bytes: number;
}
function lane(path: string): Lane {
  return { fd: openSync(path, 'wx', 0o600), hash: createHash('sha256'), bytes: 0 };
}
function append(target: Lane, text: string): void {
  const buffer = Buffer.from(text);
  writeSync(target.fd, buffer);
  target.hash.update(buffer);
  target.bytes += buffer.length;
}
const extent = <P extends string>(target: Lane, artifactId: string, relativePath: P) => ({
  artifactId,
  relativePath,
  bytes: target.bytes,
  sha256: target.hash.copy().digest('hex'),
});

const rowText = (sequence: number, series: number, totals: object[]) =>
  JSON.stringify({ kind: 'window', sequence, window: window(sequence, series, totals) }) + '\n';

/** The most series (<= 4096) whose largest record stays within the shape's row target. */
function planSeries(shape: Shape, headers: number, totals: object[]): number {
  if (shape.series) return shape.series;
  const target = shape.row!(headers);
  let low = 1;
  let high = 4096;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(rowText(65536, middle, totals)) <= target) low = middle;
    else high = middle - 1;
  }
  return low;
}

function planWindows(shape: Shape, rowBytes: number, headers: number): number {
  if (shape.windows) return shape.windows;
  return Math.min(65536, Math.floor((shape.bytes - headers) / (rowBytes + INDEX_ROW)));
}

export function generate(directory: string, name: string): void {
  const shape = shapes[name];
  if (!shape) throw new Error(`unknown shape ${name}; one of ${Object.keys(shapes).join(', ')}`);
  const root = join(directory, 'archive');
  mkdirSync(root, { mode: 0o700 });
  const dataId = id(5);
  const header = (format: string) => JSON.stringify({ format, version: 1, scope, dataArtifactId: dataId }) + '\n';
  const totals = trends();
  const headers = 2 * header('beetle-k6-metric-windows').length;
  const series = planSeries(shape, headers, totals);
  const subset = { selected: selection(Math.min(20, series)), excludedSeries: Math.max(0, series - 20) };
  const approval: K6LiveApproval = { scope, producerEpoch: id(4), subset, targetIntervalMs: null };
  const windows = planWindows(shape, Buffer.byteLength(rowText(65536, series, totals)), headers);
  const data = lane(join(root, 'metric-windows.ndjson'));
  const index = lane(join(root, 'metric-index.ndjson'));
  append(data, header('beetle-k6-metric-windows'));
  append(index, header('beetle-k6-metric-index'));
  let older: LiveMetricArchivePrefix | undefined;
  let largestRow = 0;
  for (let sequence = 1; sequence <= windows; sequence++) {
    if (sequence === windows) older = prefix(sequence - 1, data, index, dataId);
    const value = window(sequence, series, totals);
    const row = JSON.stringify({ kind: 'window', sequence, window: value }) + '\n';
    const length = Buffer.byteLength(row);
    largestRow = Math.max(largestRow, length);
    const position = {
      sequence,
      startTimeMs: value.startTimeMs,
      endTimeMs: value.endTimeMs,
      offset: data.bytes,
      length,
    };
    append(index, JSON.stringify(position) + '\n');
    append(data, row);
  }
  const newest = prefix(windows, data, index, dataId);
  closeSync(data.fd);
  closeSync(index.fd);
  if (data.bytes + index.bytes > shape.bytes || largestRow > MiB)
    throw new Error(`archive exceeds its bounds: ${data.bytes} + ${index.bytes} > ${shape.bytes} or row ${largestRow}`);
  const slot = (name: string, value: LiveMetricArchivePrefix) =>
    writeFileSync(join(root, name), encodeK6HistoryCheckpoint(value, approval, sha), { mode: 0o600, flag: 'wx' });
  slot(K6_HISTORY_CHECKPOINT_NAMES[0], newest);
  if (older && older.windows > 0) slot(K6_HISTORY_CHECKPOINT_NAMES[1], older);
  const meta = {
    shape: name,
    approval,
    subsetText: liveMetricSubsetText(subset),
    windows,
    seriesPerWindow: series,
    dataBytes: newest.data.bytes,
    indexBytes: newest.index.bytes,
    archiveBytes: newest.data.bytes + newest.index.bytes + SLOT_ALLOWANCE,
    largestRowBytes: largestRow,
    admittedBytes: ARCHIVE_BYTES,
  };
  writeFileSync(join(directory, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ ...meta, approval: undefined, subsetText: undefined }) + '\n');
}

function prefix(windows: number, data: Lane, index: Lane, dataId: string): LiveMetricArchivePrefix {
  return {
    scope,
    windows,
    endTimeMs: windows * 1000,
    data: extent(data, dataId, 'metric-windows.ndjson'),
    index: extent(index, id(6), 'metric-index.ndjson'),
  };
}

if (process.argv[1]?.match(/archive\.(ts|mjs)$/)) {
  const [directory, name] = process.argv.slice(2);
  if (!directory || !name) throw new Error('usage: archive <directory> <shape>');
  generate(directory, name);
}
