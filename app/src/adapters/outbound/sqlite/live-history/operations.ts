import type { EventBinding } from '../../../../ports/events.js';
import type { LiveMetricHistory } from '@beetle/contracts/api';

/** The interim history of a run that is still going (decision 076). */
export type LiveHistoryOperation =
  | { kind: 'listLiveAttempts' }
  | { kind: 'recordLiveFrame'; attemptId: string; nowMs: number; frame: string }
  | { kind: 'readLiveHistory'; attemptId: string }
  | { kind: 'sweepLiveHistory' };
export interface LiveAttemptList {
  readonly attempts: readonly EventBinding[];
}
export type LiveHistoryValue = LiveAttemptList | LiveMetricHistory | null | number;
