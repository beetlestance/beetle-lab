import type { SqlConnection } from '../connection.js';
import { runHistorySummaryMatches } from '@beetle/contracts/api';
import { StorageError } from '../protocol.js';
import { boundedCopy } from '../input-values.js';
import { expectAdmitted } from '../guard-state/index.js';
import type { RunHistorySummary } from '@beetle/contracts/api';

export function captureHistorySummary(value: unknown): RunHistorySummary {
  const copy = boundedCopy(value, 2048) as RunHistorySummary;
  if (!runHistorySummaryMatches(copy, { id: copy.runId, activeAttemptId: copy.attemptId }))
    throw new StorageError('invalid_input');
  return copy;
}
/** Pure row validation: the stored summary text names this Run and its active attempt. */
export function historySummaryValid(text: unknown, id: unknown, attempt: unknown): boolean {
  if (
    typeof text !== 'string' ||
    Buffer.byteLength(text) > 2048 ||
    typeof id !== 'string' ||
    typeof attempt !== 'string'
  )
    return false;
  try {
    return runHistorySummaryMatches(JSON.parse(text) as RunHistorySummary, { id, activeAttemptId: attempt });
  } catch {
    return false;
  }
}
/** Pre-update check for runs.history_summary_json: refuses as `history_summary_capture` would. */
export function admitHistorySummary(text: string, id: string, attempt: string): void {
  expectAdmitted(historySummaryValid(text, id, attempt), 'invalid history projection');
}
/** Registers only bounded pure row validation, before migration/trigger execution. */
export function registerHistoryValidation(db: SqlConnection): void {
  db.function('valid_history_summary', { deterministic: true }, (text, id, attempt) =>
    Number(historySummaryValid(text, id, attempt)),
  );
}
