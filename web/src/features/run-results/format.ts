import type { Run } from '@beetle/contracts/api';
import type { StatusTone } from '../../components/Badge.js';

const integer = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/** Display ID used across the design ("run a7f2"): the UUID's first four characters. */
export function shortId(id: string): string {
  return id.slice(0, 4).toLowerCase();
}

/** Display subsecond values in milliseconds and longer durations as a clock. */
export function formatDuration(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  if (ms > 0 && ms < 1000) return `${Math.max(1, Math.floor(ms))} ms`;
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

const timeFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
export function formatTime(iso: string): string {
  const value = Date.parse(iso);
  return Number.isFinite(value) ? timeFormat.format(value) : iso;
}

export function formatNumber(
  value: number | null | undefined,
  digits: 'integer' | 'decimal' = 'decimal',
): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return (digits === 'integer' ? integer : decimal).format(value);
}

/** Keep a positive latency distinct from a measured zero at display precision. */
export function formatLatency(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms > 0 && ms < 0.01) return '<0.01 ms';
  return `${formatNumber(ms, ms < 1 ? 'decimal' : 'integer')} ms`;
}

export function formatPercent(ratio: number | null | undefined): string | null {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return null;
  return `${decimal.format(ratio * 100)}%`;
}

const decimalUnits = { step: 1000, names: ['B', 'KB', 'MB', 'GB', 'TB'] };
const binaryUnits = { step: 1024, names: ['B', 'KiB', 'MiB', 'GiB', 'TiB'] };
/** A limit set in binary units: whole mebibytes and not whole decimal megabytes. */
const isBinary = (bytes: number) => bytes > 0 && bytes % 1_048_576 === 0 && bytes % 1_000_000 !== 0;

/**
 * Decimal units, as limits are typed and the server words them. A size that is whole in binary
 * units reads as Settings shows it, "512 MiB"; `limit` puts a measured figure in its limit's units.
 */
export function formatBytes(bytes: number | null | undefined, limit?: number): string | null {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return null;
  const { step, names } = isBinary(limit ?? bytes) ? binaryUnits : decimalUnits;
  let value = bytes;
  let unit = 0;
  while (value >= step && unit < names.length - 1) {
    value /= step;
    unit++;
  }
  return `${unit === 0 ? integer.format(value) : decimal.format(value)} ${names[unit]}`;
}

/** "2.65 CPU and 7.8 GB": the CPU and memory of a run, or the most an agent holds for one. */
export function runSize(size: { cpuMillis: number; memoryBytes: number }): string {
  return `${decimal.format(size.cpuMillis / 1000)} CPU and ${formatBytes(size.memoryBytes)}`;
}

/** Start time when 031 recorded one, otherwise the request time (labelled by the caller). */
export function startedAt(run: Pick<Run, 'startedAt' | 'requestedAt'>): { iso: string; recorded: boolean } {
  return run.startedAt ? { iso: run.startedAt, recorded: true } : { iso: run.requestedAt, recorded: false };
}

/** Wall-clock length from recorded start and finish; null when either is missing. */
export function wallClockMs(run: Pick<Run, 'startedAt' | 'finishedAt'>): number | null {
  if (!run.startedAt || !run.finishedAt) return null;
  const value = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

const reasons: Partial<Record<NonNullable<Run['reason']>, string>> = {
  memory_limit: 'Out of memory',
  output_limit: 'Output full',
  artifact_incomplete: 'Incomplete results',
  timeout: 'Timed out',
  engine_crash: 'Engine crashed',
  execution_lost: 'Execution lost',
  runtime_lost: 'Engine lost',
  setup_failed: 'Setup failed',
  invalid_config: 'Invalid configuration',
  budget_unavailable: 'Budget unavailable',
};

/** One label and tone for a run's application state and outcome; meaning is in the text. */
export function runStatus(run: Pick<Run, 'state' | 'outcome' | 'reason'>): RunStatus {
  if (run.state === 'errored') return { label: (run.reason && reasons[run.reason]) ?? 'Errored', tone: 'fail' };
  if (run.state === 'finished') return outcomeStatus[run.outcome] ?? pendingStatus;
  return stateStatus[run.state];
}

type RunStatus = { label: string; tone: StatusTone };

const stateStatus: Record<Exclude<Run['state'], 'errored' | 'finished'>, RunStatus> = {
  queued: { label: 'Queued', tone: 'info' },
  dispatching: { label: 'Queued', tone: 'info' },
  active: { label: 'Running', tone: 'running' },
  finalizing: { label: 'Finalizing', tone: 'running' },
  cancelled: { label: 'Cancelled', tone: 'skipped' },
};

const outcomeStatus: Partial<Record<Run['outcome'], RunStatus>> = {
  passed: { label: 'Passed', tone: 'pass' },
  failed: { label: 'Failed', tone: 'fail' },
  inconclusive: { label: 'Not judged', tone: 'neutral' },
};

const pendingStatus: RunStatus = { label: 'Pending', tone: 'neutral' };

export function reasonLabel(reason: Run['reason']): string | null {
  return reason ? (reasons[reason] ?? reason.replaceAll('_', ' ')) : null;
}
