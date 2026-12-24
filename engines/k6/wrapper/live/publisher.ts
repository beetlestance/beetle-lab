import type { LiveMetricArchivePrefix } from '@beetle/contracts/api';
import { gzipSync, constants } from 'node:zlib';
import { MAILBOX_PAYLOAD_BYTES } from '@beetle/contracts/live-mailbox';
import {
  captureLiveMetricSnapshot,
  encodeEndpointRows,
  encodeEndpointTotals,
  encodeLiveMetricSnapshot,
  type LiveMetricSnapshot,
} from '@beetle/contracts/api';
import { EndpointTally } from '@beetle/contracts/k6-live';
import type { MetricWindow } from '@beetle/contracts/metrics';
import { validClock, type CapturedOptions } from './options.js';
import { projectWindow } from './project.js';
import { liveTargetReadings } from './target.js';
import type {
  LiveMetricPublisher,
  LiveMetricPublisherState,
  LiveMetricFailure,
  LiveMetricCloseResult,
} from './types.js';

export class Publisher implements LiveMetricPublisher {
  private readonly facts: LiveMetricPublisherState = {
    status: 'open',
    reason: null,
    sourceSequence: 0,
    publishedSequence: 0,
    coalescedWindows: 0,
    discardedOnStop: 0,
    pending: false,
    targetOmittedFrames: 0,
    writing: false,
    chargedBytes: 0,
  };
  private values = { ...this.facts };
  private pending: LiveMetricSnapshot | undefined;
  private readonly tally: EndpointTally | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private original: Promise<void> | undefined;
  private closing: Promise<LiveMetricCloseResult> | undefined;
  private readonly controller = new AbortController();
  private lastClock: { wall: number; monotonic: number };
  private lastEnd = -1;
  private lastIssued: number | undefined;
  private issued = 0;
  private readonly abort = () => {
    void this.stop();
  };

  constructor(private readonly options: CapturedOptions) {
    this.tally = options.endpoints ? new EndpointTally(options.endpoints) : undefined;
    this.lastClock = options.initial;
    this.deadline = setTimeout(() => this.fail('deadline'), options.timeoutMs);
    options.signal?.addEventListener('abort', this.abort, { once: true });
    if (options.signal?.aborted) void this.stop();
  }
  state(): Readonly<LiveMetricPublisherState> {
    return Object.freeze({ ...this.values });
  }
  accept(window: MetricWindow): boolean {
    if (this.values.status !== 'open') return false;
    const clock = this.readClock();
    if (!clock) return false;
    try {
      if (this.values.sourceSequence >= 65536 || window.startTimeMs < this.lastEnd) throw new Error();
      const projected = projectWindow(window, this.options.frame.subset);
      const endpoints = this.endpointPart(window);
      const sourceSequence = this.values.sourceSequence + 1;
      const coalescedWindows = this.values.coalescedWindows + (this.pending ? 1 : 0);
      // Issuance stays stable across success/cleanup microtasks for the current original.
      const publishedSequence = this.issued + 1;
      this.pending = captureLiveMetricSnapshot(
        {
          ...this.options.frame,
          ...projected,
          ...(endpoints ? { endpoints } : {}),
          sourceSequence,
          publishedSequence,
          coalescedWindows,
          capturedAtMs: clock.wall,
          publishedAtMs: clock.wall,
        },
        this.options.hash,
      );
      this.lastEnd = window.endTimeMs;
      this.values = { ...this.values, sourceSequence, coalescedWindows, pending: true };
      this.schedule(clock.monotonic);
      return true;
    } catch {
      this.fail('invalid_input');
      return false;
    }
  }
  /** Every window is counted, also the ones a later frame replaces before it is published. */
  private endpointPart(window: MetricWindow): LiveMetricSnapshot['endpoints'] {
    if (!this.tally) return undefined;
    const rows = this.tally.add(window.series);
    return { window: encodeEndpointRows(rows), total: encodeEndpointTotals(this.tally.totals()) };
  }
  private readClock() {
    try {
      const next = { wall: this.options.clock.wall(), monotonic: this.options.clock.monotonic() };
      if (!validClock(next) || next.wall < this.lastClock.wall || next.monotonic < this.lastClock.monotonic)
        throw new Error();
      this.lastClock = next;
      if (next.monotonic - this.options.initial.monotonic >= this.options.timeoutMs) {
        this.fail('deadline');
        return;
      }
      return next;
    } catch {
      this.fail('clock');
      return;
    }
  }
  private schedule(monotonic: number): void {
    if (this.values.status !== 'open' || this.original || this.timer !== undefined || !this.pending) return;
    const wait = this.lastIssued === undefined ? 0 : Math.max(0, 2000 - (monotonic - this.lastIssued));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.publish();
    }, wait);
  }
  private publish(): void {
    if (this.values.status !== 'open' || this.original || !this.pending) return;
    const clock = this.readClock();
    if (!clock) return;
    if (this.lastIssued !== undefined && clock.monotonic - this.lastIssued < 2000) {
      this.schedule(clock.monotonic);
      return;
    }
    const bytes = this.encode({ ...this.pending, publishedAtMs: clock.wall });
    if (!bytes) {
      this.fail('invalid_input');
      return;
    }
    if (!this.readClock()) return;
    if (!this.fitsLifetimeBudget(bytes.length)) {
      this.fail('quota');
      return;
    }
    const sequence = this.pending.publishedSequence;
    this.pending = undefined;
    this.issued++;
    this.lastIssued = clock.monotonic;
    this.values = {
      ...this.values,
      writing: true,
      pending: false,
      chargedBytes: this.values.chargedBytes + bytes.length,
    };
    const original = Promise.resolve()
      .then(() => this.options.sink.write(bytes, this.controller.signal))
      .then(
        () => {
          this.values = { ...this.values, publishedSequence: sequence };
        },
        () => this.fail('sink'),
      )
      .finally(() => {
        this.original = undefined;
        this.values = { ...this.values, writing: false };
        if (this.values.status === 'open') {
          const current = this.readClock();
          if (current) this.schedule(current.monotonic);
        }
      });
    this.original = original;
  }
  /** Optional archive evidence never displaces available target readings or affordable metrics. */
  private encode(captured: LiveMetricSnapshot): Uint8Array | undefined {
    const frame = this.affordable(captured);
    const target = this.targetBlock(frame.publishedAtMs);
    let base = target ? { ...frame, target } : frame;
    let bytes = this.compress(base);
    if (!bytes && target) {
      this.values = { ...this.values, targetOmittedFrames: this.values.targetOmittedFrames + 1 };
      base = frame;
      bytes = this.compress(base);
    }
    if (!bytes) return undefined;
    return this.enrichArchive(base, bytes);
  }
  /** The endpoint part must never end the live view early: it stays only if every write still to come could carry it. */
  private affordable(frame: LiveMetricSnapshot): LiveMetricSnapshot {
    if (!frame.endpoints) return frame;
    const bytes = this.compress(frame)?.length;
    const remaining = this.options.maximumProducedBytes - this.values.chargedBytes;
    if (bytes !== undefined && bytes * (this.maximumWrites() - this.issued) <= remaining) return frame;
    const { endpoints, ...rest } = frame;
    void endpoints;
    return rest;
  }
  private enrichArchive(base: LiveMetricSnapshot, bytes: Uint8Array): Uint8Array {
    try {
      const archivePrefix = this.options.archivePrefix?.();
      if (!archivePrefix) return bytes;
      const prefix = this.withTargetPrefix(archivePrefix);
      const enriched = this.compress({ ...base, archivePrefix: prefix });
      if (enriched && this.fitsLifetimeBudget(enriched.length)) return enriched;
      const metricOnly = prefix !== archivePrefix ? this.compress({ ...base, archivePrefix }) : undefined;
      return metricOnly && this.fitsLifetimeBudget(metricOnly.length) ? metricOnly : bytes;
    } catch {
      return bytes;
    }
  }
  private withTargetPrefix(archive: LiveMetricArchivePrefix): LiveMetricArchivePrefix {
    try {
      const source = this.options.target;
      if (!source) return archive;
      const target = source.archivePrefix?.();
      return target && target.intervalMs === source.intervalMs ? { ...archive, target } : archive;
    } catch {
      return archive;
    }
  }
  private targetBlock(publishedAtMs: number): LiveMetricSnapshot['target'] {
    if (!this.options.target) return undefined;
    try {
      return liveTargetReadings(this.options.target, publishedAtMs);
    } catch {
      this.values = { ...this.values, targetOmittedFrames: this.values.targetOmittedFrames + 1 };
      return undefined;
    }
  }
  private compress(frame: LiveMetricSnapshot): Uint8Array | undefined {
    try {
      return gzipSync(encodeLiveMetricSnapshot(frame, this.options.hash), {
        level: constants.Z_BEST_SPEED,
        maxOutputLength: MAILBOX_PAYLOAD_BYTES,
      });
    } catch {
      return undefined;
    }
  }
  private maximumWrites(): number {
    return Math.min(65536, 1 + Math.floor(this.options.timeoutMs / 2000));
  }
  private fitsLifetimeBudget(bytes: number): boolean {
    const maximumWrites = this.maximumWrites();
    return this.issued < maximumWrites && bytes <= this.options.maximumProducedBytes - this.values.chargedBytes;
  }
  private fail(reason: LiveMetricFailure): void {
    this.values = { ...this.values, status: 'failed', reason: this.values.reason ?? reason };
    this.clearTimers();
    this.controller.abort();
  }
  private clearTimers(): void {
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    this.timer = undefined;
    this.deadline = undefined;
  }
  stop(): Promise<LiveMetricCloseResult> {
    if (this.closing) return this.closing;
    const original = this.original;
    this.closing = Promise.resolve().then(() => this.finish(original));
    this.values = {
      ...this.values,
      status: this.values.reason ? 'failed' : 'stopping',
      pending: false,
      discardedOnStop: this.pending ? 1 : 0,
    };
    this.pending = undefined;
    this.clearTimers();
    this.options.signal?.removeEventListener('abort', this.abort);
    this.controller.abort();
    return this.closing;
  }
  close(): Promise<LiveMetricCloseResult> {
    return this.stop();
  }
  private async finish(original: Promise<void> | undefined): Promise<LiveMetricCloseResult> {
    await original;
    try {
      await this.options.sink.close();
      this.values = { ...this.values, status: this.values.reason ? 'failed' : 'closed' };
      return Object.freeze({ quiescence: 'confirmed', state: this.state() });
    } catch {
      this.fail('cleanup');
      return Object.freeze({ quiescence: 'failed', state: this.state() });
    }
  }
}
