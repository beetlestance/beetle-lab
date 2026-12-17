/**
 * Host calibration validity check and the attempt sequence (decision 062). Calibration can only
 * withhold a verdict; it never changes the 5% target, and a clean host's miss stays a miss.
 * Amended 18 December 2026: a slow trial sets aside only its off/on pair. On a host with a slow
 * trial, at least three clean pairs that meet the target pass; anything else stays inconclusive,
 * so a miss is only ever declared on a host with no slow trial (a uniformly slowed host can hide
 * from the median, as in 2.4.0's first attempt).
 */
export const calibrationThresholdPercent = 10;
export const minimumCleanPairs = 3;
export const maximumAttempts = 2;
export type AttemptVerdict = 'passed' | 'target-missed' | 'inconclusive' | 'failed';
export type Outcome = 'passed' | 'target-missed' | 'inconclusive-twice' | 'failed';
interface Calibrated {
  index: number;
  warmup: boolean;
  calibrationMs: number;
}
function median(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
/** A measured trial is slow when its calibration is more than 10% over the measured median. */
export function hostCheck(trials: readonly Calibrated[]) {
  const measured = trials.filter((trial) => !trial.warmup);
  if (measured.length === 0) throw Error('Calibration needs measured trials');
  const medianMs = median(measured.map((trial) => trial.calibrationMs));
  const slowIndices = measured
    .filter((trial) => trial.calibrationMs * 100 > medianMs * (100 + calibrationThresholdPercent))
    .map((trial) => trial.index);
  const slowestMs = Math.max(...measured.map((trial) => trial.calibrationMs));
  return {
    thresholdPercent: calibrationThresholdPercent,
    medianMs,
    slowestPercent: (slowestMs / medianMs - 1) * 100,
    slowIndices,
    hostStable: slowIndices.length === 0,
  };
}
/** `judgeable`: enough clean pairs remain to judge the target. */
export function attemptVerdict(targetMet: boolean, hostStable: boolean, judgeable = hostStable): AttemptVerdict {
  if (!judgeable) return 'inconclusive';
  if (targetMet) return 'passed';
  return hostStable ? 'target-missed' : 'inconclusive';
}
/** Only an inconclusive first attempt is repeated, and only once. */
export function shouldRepeat(verdicts: readonly AttemptVerdict[]) {
  return verdicts.length === 1 && verdicts[0] === 'inconclusive';
}
/** The job's outcome; any sequence the driver could not have produced fails. */
export function overall(verdicts: readonly AttemptVerdict[]): Outcome {
  const [first, second, ...rest] = verdicts;
  if (first === undefined || rest.length > 0) return 'failed';
  if (second === undefined) return first === 'inconclusive' ? 'failed' : first;
  if (first !== 'inconclusive') return 'failed';
  return second === 'inconclusive' ? 'inconclusive-twice' : second;
}
const measuredVerdicts: readonly string[] = ['passed', 'target-missed', 'inconclusive'];
/**
 * One attempt's verdict from its private outcome and exit code. Anything but a cleaned-up,
 * measured attempt that exited by itself with a code agreeing with its status is a failure, which
 * is never repeated.
 */
export function outcomeVerdict(outcome: unknown, exitCode: number | null): AttemptVerdict {
  if (typeof outcome !== 'object' || outcome === null || Array.isArray(outcome)) return 'failed';
  const row = outcome as Record<string, unknown>;
  if (row.phase !== 'evidence' || row.cleanupVerified !== true) return 'failed';
  if (typeof row.status !== 'string' || !measuredVerdicts.includes(row.status)) return 'failed';
  if (exitCode === null || (exitCode === 0) !== (row.status === 'passed')) return 'failed';
  return row.status as AttemptVerdict;
}
