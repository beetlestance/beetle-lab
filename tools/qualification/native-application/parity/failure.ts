import { nativeFailure, nativeFailureCodes, nativeFailureFiles } from '../compose/failure.js';
const files = [
  'parity-run',
  'parity-result',
  'parity-counters',
  'parity-config',
  'parity-target',
  'parallel-run',
  'parallel-author',
  'parallel-observe',
  'parallel-reads',
  'idle-run',
  'idle-observe',
  'idle-burner',
  'soak-run',
  'soak-advanced',
  'soak-window',
  'soak-final',
  'bounded-load-run',
  'bounded-load-final',
  'bounded-load-numeric',
  'bounded-load-memory',
];
/** Engine, parallel, idle, long-stream and repeated-memory cases: no raw message, stack, assertion values or submitted data may leave the runner. */
export function parityFailure(error: unknown) {
  const known = nativeFailure(error);
  if (!(error instanceof Error)) return known;
  const match =
    /native-application\/(parity\/(?:run|result|counters|config|target)|parallel\/(?:run|author|observe|reads)|idle\/(?:run|observe|burner)|soak\/(?:run|advanced|window|final)|bounded-load\/(?:run|final|numeric|memory))\.(?:ts|js):(\d{1,4}):(\d{1,4})\b/.exec(
      error.stack ?? '',
    );
  return {
    ...known,
    site: match ? { file: match[1]!.replace('/', '-'), line: Number(match[2]), column: Number(match[3]) } : known.site,
    settlement: settlement((error as { settlement?: unknown }).settlement),
  };
}
export const states = ['queued', 'dispatching', 'active', 'finalizing', 'finished', 'cancelled', 'errored'];
const outcomes = ['pending', 'passed', 'failed', 'inconclusive'];
const validations = ['pending', 'passed', 'failed'];
export const reasons = [
  'invalid_config',
  'unsupported_capability',
  'budget_unavailable',
  'setup_failed',
  'engine_crash',
  'memory_limit',
  'timeout',
  'clock_integrity',
  'output_limit',
  'cancelled',
  'execution_lost',
  'artifact_incomplete',
  'cursor_expired',
  'conflicting_digest',
  'invalid_protocol',
];
const member = (allowed: readonly string[], value: unknown) =>
  typeof value === 'string' && allowed.includes(value) ? value : null;
/** A run that settled without finishing: only the public API's closed enums, never its note or names. */
function settlement(input: unknown) {
  const row = object(input);
  const state = member(states, row.state);
  if (state === null) return null;
  return {
    state,
    outcome: member(outcomes, row.outcome),
    validationStatus: member(validations, row.validationStatus),
    reason: member(reasons, row.reason),
  };
}
function object(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
}
function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 9999;
}
function location(input: unknown) {
  const site = object(input);
  const allowed = [...files, ...nativeFailureFiles];
  return typeof site.file === 'string' &&
    allowed.includes(site.file) &&
    coordinate(site.line) &&
    coordinate(site.column)
    ? { file: site.file, line: site.line, column: site.column }
    : null;
}
function publicStatus(input: unknown) {
  return typeof input === 'number' && Number.isInteger(input) && input >= 100 && input <= 599 ? input : null;
}
/** Validate again at the upload boundary; private evidence is not trusted output. */
export function publicParityFailure(input: unknown) {
  const row = object(input);
  return {
    code: typeof row.code === 'string' && nativeFailureCodes.has(row.code) ? row.code : 'internal',
    site: location(row.site),
    publicStatus: publicStatus(row.publicStatus),
    settlement: settlement(row.settlement),
  };
}
