import type { RunRecording } from '@beetle/contracts/api';
import type { RecordingName } from '@beetle/contracts/recordings';
import { formatBytes, formatPercent } from '../../run-results/format.js';

export const titles: Readonly<Record<RecordingName, string>> = {
  cpuProfile: 'CPU profile',
  memoryProfile: 'Memory held by function',
  heapSnapshot: 'Heap snapshot',
};

/** Why a chosen recording is not there. */
export const reasons: Readonly<Record<NonNullable<RunRecording['reason']>, string>> = {
  not_configured: 'The suite revision has no path for this recording.',
  not_offered: 'The service has no route at the configured path.',
  busy: 'The service said a recording was already running.',
  refused: 'The service refused to record.',
  unreachable: 'The service could not be reached.',
  timeout: 'The service did not answer in time.',
  too_large: 'The recording was larger than its size limit, so it was not kept.',
  empty: 'The service returned an empty recording.',
  no_time: 'The run had no time left to collect the recording.',
  cancelled: 'The run was cancelled before the recording was collected.',
  not_collected: 'The run ended before the recording was collected.',
};

export const unread: Readonly<Record<string, string>> = {
  pending: 'Reading the recording…',
  limit: 'This recording is too complex to summarize here. Download it and open it in your own tool.',
  malformed:
    'This is not a profile Lab can read for this recording (V8, or pprof with CPU time or memory in use), or it is damaged. Download it to check what the service returned.',
  unavailable: 'The summary is unavailable right now. The file can still be downloaded.',
};

/** Added to a missing heap snapshot: a Go service has no route that would give one. */
export const SNAPSHOT_NODE_ONLY = ' Heap snapshots are taken from Node.js services only.';

/** A file name and, when the profile gives one, its line. */
export const location = (url: string, line: number) => (line > 0 ? `${url}:${line}` : url);

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export function amount(value: number, unit: 'microseconds' | 'bytes'): string {
  if (unit === 'bytes') return formatBytes(value) ?? String(value);
  return `${whole.format(value / 1000)} ms`;
}
export function share(value: number, total: number): string {
  return formatPercent(total > 0 ? value / total : 0) ?? '';
}
