import { K6_DIAGNOSTIC_BYTES } from '@beetle/contracts/k6-diagnostics';
import { K6_NATIVE_LOG_BYTES } from '@beetle/contracts/k6-native-log';
import { RECORDINGS_REPORT } from '@beetle/contracts/recordings';
import { AttemptError } from './types.js';
import type { StagedHeaders } from '../input/index.js';
import type { ExecutionLimits } from '../execution/index.js';
const MiB = 1_048_576;
/** A reader accepts 32 MiB of chart history; this leaves it room whatever a run's output limit is. */
const HISTORY_MAXIMUM_BYTES = 31 * MiB;
function enabledBytes(enabled: boolean, bytes: number): number {
  return enabled ? bytes : 0;
}
export interface OutputReservation {
  readonly control: number;
  readonly numeric: number;
  readonly warnings: number;
  readonly diagnostics: number;
  readonly nativeLog: number;
  readonly reports: number;
  readonly result: number;
  readonly target: number;
  readonly targetHistory: number;
  /** Profiles the run chose (decision 084), with their report file. */
  readonly recordings: number;
  readonly live: number;
  readonly build: number;
  readonly execution: number;
  readonly history: number;
  readonly historyCollect: number;
}
/** The profiles and their report file (decision 084). */
function recordingReserve(space = 0): number {
  return enabledBytes(space > 0, space + RECORDINGS_REPORT.maximumBytes);
}
/** The live mailbox's share is of the limit the run had before its recordings were added. */
function liveReserve(enabled: boolean, total: number, recordingSpace = 0): number {
  return enabledBytes(enabled, Math.min(8 * MiB, Math.floor((total - recordingSpace) / 8)));
}
/** Logical retained/peak file bytes; parser work and physical disk blocks are separate. */
export function reserveOutput(
  total: number,
  targetSampling = false,
  liveMailbox = false,
  recordingSpace?: number,
): OutputReservation {
  if (!Number.isSafeInteger(total) || total < 1) throw new AttemptError('output_limit');
  const control = Math.min(64 * MiB, Math.max(65_536, Math.floor(total / 32)));
  const reports = 524_288;
  const warnings = 4096;
  const diagnostics = K6_DIAGNOSTIC_BYTES;
  // Decision 046: the raw log is carved from the numeric MiB, so the minimum budget is unchanged.
  const nativeLog = K6_NATIVE_LOG_BYTES;
  const numeric = MiB - warnings - diagnostics - nativeLog;
  const result = 65_536;
  const target = enabledBytes(targetSampling, MiB);
  const targetHistory = enabledBytes(targetSampling, enabledBytes(liveMailbox, MiB));
  const live = liveReserve(liveMailbox, total, recordingSpace);
  // Admission added exactly this to the run's output limit, so nothing else shrinks for it.
  const recordings = recordingReserve(recordingSpace);
  const available =
    total -
    control -
    numeric -
    warnings -
    diagnostics -
    nativeLog -
    result -
    MiB -
    target -
    targetHistory -
    live -
    reports -
    recordings;
  if (!Number.isSafeInteger(available)) throw new AttemptError('output_limit');
  const history = Math.min(256 * MiB, Math.floor(available / 4));
  const build = Math.min(89 * MiB, available - history);
  if (history < 65_536 || build < 65_536) throw new AttemptError('output_limit');
  const execution = build + MiB + history + targetHistory;
  if (
    !Number.isSafeInteger(
      control +
        numeric +
        warnings +
        diagnostics +
        nativeLog +
        result +
        execution +
        target +
        live +
        reports +
        recordings,
    ) ||
    control + numeric + warnings + diagnostics + nativeLog + result + execution + target + live + reports + recordings >
      total
  )
    throw new AttemptError('output_limit');
  return Object.freeze({
    control,
    numeric,
    warnings,
    diagnostics,
    nativeLog,
    reports,
    result,
    target,
    targetHistory,
    recordings,
    live,
    build,
    execution,
    history,
    historyCollect: history,
  });
}

/** The prepare and collect limits cover their own files; the shared journal has its own reservation. */
export function phaseReservation(reserved: OutputReservation, manifest: StagedHeaders['manifest']): OutputReservation {
  const prepare = manifest.phases.find((phase) => phase.phase === 'prepare')!.outputBytes;
  const collect = manifest.phases.find((phase) => phase.phase === 'collect')!.outputBytes;
  const build = Math.min(reserved.build, prepare);
  // Execute has no share of its own: the run's output limit, carved above, is the only bound. Chart history
  // takes what the compiled script leaves of it, so a long run need not reserve four times its history.
  const history = Math.min(reserved.history + reserved.build - build, HISTORY_MAXIMUM_BYTES - reserved.targetHistory);
  const historyCollect =
    collect -
    MiB -
    reserved.numeric -
    reserved.warnings -
    reserved.diagnostics -
    reserved.nativeLog -
    reserved.target -
    reserved.reports;
  if (history < 65_536 || historyCollect < 65_536 || prepare < 1) throw new AttemptError('output_limit');
  return Object.freeze({
    ...reserved,
    build,
    history,
    historyCollect,
    execution: build + MiB + history + reserved.targetHistory,
  });
}

export function numericAllowance(reserved: OutputReservation, collect: number, summaryBytes: number): number {
  if (!Number.isSafeInteger(summaryBytes) || summaryBytes < 0 || summaryBytes > MiB)
    throw new AttemptError('output_limit');
  const remaining = collect - summaryBytes;
  if (!Number.isSafeInteger(remaining) || remaining < 1) throw new AttemptError('output_limit');
  return Math.min(reserved.numeric, remaining);
}

/** Native execution receives only its carved allowance; parsing limits do not raise it. */
export function executionLimits(reserved: OutputReservation, collectMs: number): ExecutionLimits {
  return Object.freeze({
    maximumBuildBytes: reserved.build,
    reservedOutputBytes: reserved.execution,
    maximumMetricBytes: 68_719_476_736,
    maximumMetricRecords: 268_435_456,
    maximumDiagnosticBytes: 65_536,
    drainTimeoutMs: 1000,
    collectionTimeoutMs: Math.min(30_000, collectMs),
  });
}
