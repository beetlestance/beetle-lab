import type {
  LiveMetricHash,
  LiveMetricScope,
  LiveMetricSubset,
  LiveMetricArchivePrefix,
  LiveTargetArchivePrefix,
} from '@beetle/contracts/api';
import type { MetricWindow } from '@beetle/contracts/metrics';
import type { TargetRuntimeSample } from '@beetle/contracts/target-runtime';

export type LiveMetricFailure = 'invalid_input' | 'clock' | 'quota' | 'deadline' | 'sink' | 'cleanup';
/** Trusted port: write/close promises own the actual originals through settlement. */
export interface LiveMetricSink {
  write(bytes: Uint8Array, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}
export interface LiveMetricClock {
  wall(): number;
  monotonic(): number;
}
/** Trusted in-process target sampler view; read synchronously at publication, never awaited. */
export interface LiveTargetSource {
  readonly intervalMs: number;
  recent(limit: number): readonly TargetRuntimeSample[];
  /** Optional completed recording bytes; advisory and independently approved. */
  archivePrefix?(): LiveTargetArchivePrefix | undefined;
}
export interface LiveMetricPublisherOptions {
  readonly scope: LiveMetricScope;
  readonly producerEpoch: string;
  readonly subset: LiveMetricSubset;
  readonly hash: LiveMetricHash;
  readonly timeoutMs: number;
  readonly maximumProducedBytes: number;
  readonly sink: LiveMetricSink;
  readonly clock?: LiveMetricClock;
  readonly signal?: AbortSignal;
  /** Approved request count; the publisher then sends every endpoint's figures beside the series. */
  readonly endpoints?: number;
  /** Present only when the approved configuration samples the target. */
  readonly target?: LiveTargetSource;
  /** Trusted synchronous archive owner; absence/failure must leave metric publication intact. */
  readonly archivePrefix?: () => LiveMetricArchivePrefix | undefined;
}
export interface LiveMetricPublisherState {
  readonly status: 'open' | 'stopping' | 'closed' | 'failed';
  readonly reason: LiveMetricFailure | null;
  readonly sourceSequence: number;
  readonly publishedSequence: number;
  readonly coalescedWindows: number;
  readonly discardedOnStop: 0 | 1;
  readonly pending: boolean;
  /** Frames whose target block was dropped to stay inside the frame bound. */
  readonly targetOmittedFrames: number;
  readonly writing: boolean;
  /** Conservative full-buffer charge made before each write, not measured disk bytes. */
  readonly chargedBytes: number;
}
export interface LiveMetricCloseResult {
  readonly quiescence: 'confirmed' | 'failed';
  readonly state: Readonly<LiveMetricPublisherState>;
}
export interface LiveMetricPublisher {
  /** True means admitted to the latest slot, not published or authoritative. */
  accept(window: MetricWindow): boolean;
  state(): Readonly<LiveMetricPublisherState>;
  /** Fences synchronously; both methods return the same retained completion promise. */
  stop(): Promise<LiveMetricCloseResult>;
  close(): Promise<LiveMetricCloseResult>;
}
export class LiveMetricPublisherError extends Error {
  constructor(readonly code: 'invalid_options') {
    super('Live metric publisher rejected');
    this.name = 'LiveMetricPublisherError';
  }
}
