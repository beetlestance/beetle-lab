import type { LiveMetricHistory, LiveMetricSnapshot } from '@beetle/contracts/api';
import type { EventBinding } from './events.js';

/**
 * The interim history of a run that is still going (decision 076): the live frames the engine pushes,
 * kept bounded per attempt until the recorded chart replaces them.
 */
export interface LiveHistoryStore {
  /** Attempts of runs that are going and acknowledged by the agent, at most 32. */
  attempts(): Promise<readonly EventBinding[]>;
  /** Adds one verified frame; a frame closer to the last one than the thinning stride is not kept. */
  record(attemptId: string, frame: LiveMetricSnapshot, nowMs: number): Promise<void>;
  /** The history so far, or null when no window with an archive prefix has been kept. */
  read(attemptId: string): Promise<LiveMetricHistory | null>;
  /** Drops the history of attempts whose recorded chart exists; returns how many. */
  sweep(): Promise<number>;
}
