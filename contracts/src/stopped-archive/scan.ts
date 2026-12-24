import { captureMetricWindow, metricSeriesIdentity, projectMetricSeries } from '../metrics/index.js';
import { HISTORY_DATA_VERSION } from '../history-record/index.js';
import { liveMetricScopeMatches, validateApi } from '../api/index.js';
import type { LiveMetricHistory } from '../api/index.js';
import { ArchiveScanError } from './types.js';
import type { ArchiveHost, ArchiveScanOptions } from './types.js';
import { HistorySamples } from './samples.js';
import { PrefixLines } from './lines.js';
import { fields, required } from './records.js';
import { targetSamples } from './target.js';
import { encodeEndpointRows, encodeEndpointTotals } from '../api/endpoint-rows.js';
import { EndpointTally } from '../k6-live/endpoints.js';
export type PrefixHistory = LiveMetricHistory;

function header(input: unknown, lane: 'data' | 'index', options: ArchiveScanOptions): void {
  const value = fields(input, ['format', 'version', 'scope', 'dataArtifactId']);
  const scope = validateApi('LiveMetricScope', value.scope);
  if (
    !scope.ok ||
    !liveMetricScopeMatches(scope.value, options.scope) ||
    !(value.version === 1 || (lane === 'data' && value.version === HISTORY_DATA_VERSION)) ||
    value.format !== (lane === 'data' ? 'beetle-k6-metric-windows' : 'beetle-k6-metric-index') ||
    typeof value.dataArtifactId !== 'string' ||
    value.dataArtifactId.toLowerCase() !== options.prefix.data.artifactId.toLowerCase()
  )
    throw new ArchiveScanError('integrity');
}
/** Both prefix hashes and all records are verified, even when only 900 windows are retained. */
export async function scan(host: ArchiveHost, options: ArchiveScanOptions): Promise<PrefixHistory> {
  const data = new PrefixLines(host.source, host.hasher, 'data', options.prefix.data);
  const index = new PrefixLines(host.source, host.hasher, 'index', options.prefix.index);
  header((await required(data, 1024)).value, 'data', options);
  header((await required(index, 1024)).value, 'index', options);
  const selected = new Map(options.subset.selected.map((row) => [metricSeriesIdentity(row), row.ordinal]));
  const result: PrefixHistory = {
    prefix: options.prefix,
    scope: options.scope,
    producerEpoch: options.producerEpoch,
    subset: options.subset,
    subsetDigest: options.subsetDigest,
    sampled: options.prefix.windows > 900,
    samples: [],
  };
  if (options.prefix.target) result.targetSamples = await targetSamples(host, options);
  const limit = Math.min(900, options.prefix.windows);
  let next = 1;
  let previousEnd = -1;
  const samples = new HistorySamples(result);
  let selectedCount = 0;
  const tally = options.endpoints ? new EndpointTally() : undefined;
  for (let sequence = 1; sequence <= options.prefix.windows; sequence++) {
    host.check();
    const row = await required(data, 1048576);
    const position = (await required(index, 256)).value;
    const window = checkedWindow(row, position, sequence, previousEnd);
    previousEnd = window.endTimeMs;
    // Every window counts towards the totals, kept or not.
    const endpoints = tally?.add(window.series);
    if (sequence === next) {
      samples.add(sampleOf(window, sequence, selected, endpoints));
      selectedCount++;
      next = keptSequence(selectedCount, limit, options.prefix.windows);
    }
  }
  if (previousEnd !== options.prefix.endTimeMs || (await data.next(256)) || (await index.next(256)))
    throw new ArchiveScanError('integrity');
  data.verify();
  index.verify();
  host.check();
  result.samples = samples.values();
  result.sampled = result.samples.length < options.prefix.windows;
  if (tally) result.endpointTotals = encodeEndpointTotals(tally.totals());
  return result;
}

/** The sequence of the next window to keep, so that `limit` of them spread over all, both ends included. */
function keptSequence(kept: number, limit: number, windows: number): number {
  return limit === 1 ? Number.POSITIVE_INFINITY : 1 + Math.floor((kept * (windows - 1)) / (limit - 1));
}
/** The kept window: the approved series, and every endpoint's figures when they are asked for. */
function sampleOf(
  window: ReturnType<typeof checkedWindow>,
  sequence: number,
  selected: ReadonlyMap<string, number>,
  endpoints: ReturnType<EndpointTally['add']> | undefined,
) {
  const series = window.series.flatMap((value) => {
    const ordinal = selected.get(metricSeriesIdentity(value));
    return ordinal === undefined ? [] : [projectMetricSeries(value, ordinal)];
  });
  return {
    sequence,
    startTimeMs: window.startTimeMs,
    endTimeMs: window.endTimeMs,
    series,
    ...(endpoints ? { endpoints: encodeEndpointRows(endpoints) } : {}),
  };
}

function checkedWindow(
  row: Awaited<ReturnType<typeof required>>,
  input: unknown,
  sequence: number,
  previousEnd: number,
) {
  const position = fields(input, ['sequence', 'startTimeMs', 'endTimeMs', 'offset', 'length']);
  const record = fields(row.value, ['kind', 'sequence', 'window']);
  if (record.kind !== 'window' || record.sequence !== sequence) throw new ArchiveScanError('integrity');
  const window = windowValue(record.window);
  if (
    position.sequence !== sequence ||
    position.offset !== row.offset ||
    position.length !== row.bytes ||
    position.startTimeMs !== window.startTimeMs ||
    position.endTimeMs !== window.endTimeMs ||
    window.startTimeMs < previousEnd
  )
    throw new ArchiveScanError('integrity');
  return window;
}
function windowValue(input: unknown) {
  try {
    return captureMetricWindow(input);
  } catch {
    throw new ArchiveScanError('integrity');
  }
}
