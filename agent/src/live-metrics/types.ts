import type { LiveMetricScope, LiveMetricSnapshot, LiveMetricSubset } from '@beetle/contracts/api';
import type { LiveReadReply } from '../engine-provider/index.js';
import type { Operation } from '../backends/docker/index.js';
/** Supplied by trusted compile/launch authority, never inferred from a received frame. */
export interface LiveMetricApproval {
  readonly scope: LiveMetricScope;
  readonly producerEpoch: string;
  readonly subset: LiveMetricSubset;
  /** Approved target sampling interval; null/absent means a frame carrying target readings is refused. */
  readonly targetIntervalMs?: number | null;
  /** Approved request count; absent means a frame carrying endpoint rows is refused. */
  readonly endpoints?: number;
}
export interface LiveMetricReaderOptions {
  readonly approval: LiveMetricApproval;
  /** This port owns the actual HTTP request/response originals through physical close. */
  read(operation: Operation): Promise<LiveReadReply>;
  readonly clock?: { wall(): number; monotonic(): number };
}
export type LiveMetricReadFailure =
  | 'invalid_input'
  | 'busy'
  | 'closed'
  | 'unavailable'
  | 'deadline'
  | 'aborted'
  | 'scope'
  | 'epoch'
  | 'subset'
  | 'target'
  | 'ordering'
  | 'stale'
  | 'clock';
export type LiveMetricRead =
  | {
      readonly ok: true;
      readonly frame: LiveMetricSnapshot;
      readonly freshUntilMonotonicMs: number;
      /** Not read now: the last verified frame, repeated after the load ended. */
      readonly held?: true;
    }
  | { readonly ok: false; readonly reason: LiveMetricReadFailure };
