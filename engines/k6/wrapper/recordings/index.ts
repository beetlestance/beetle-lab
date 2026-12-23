import {
  chosenRecordings,
  PROFILE_NAMES,
  recordingFormat,
  recordingFile,
  RECORDINGS,
} from '@beetle/contracts/recordings';
import type {
  ProfileName,
  RecordingChoice,
  RecordingName,
  RecordingOutcome,
  RecordingPaths,
  RecordingReason,
  RecordingsReport,
} from '@beetle/contracts/recordings';
import { post, recordingUrl } from './calls.js';

const START_TIMEOUT_MS = 10_000;
/** A stop that only frees the service: its recording is not kept. */
const DISCARD_TIMEOUT_MS = 1_000;

export interface RecordingOptions {
  readonly target: string;
  readonly paths: RecordingPaths | undefined;
  readonly choice: RecordingChoice | undefined;
  readonly fetch?: typeof globalThis.fetch;
}
export interface Recorded {
  readonly name: RecordingName;
  readonly content: Uint8Array;
}

/**
 * The profiles of one attempt: started before the load, stopped after it. Nothing here throws, and
 * the service ends a recording by itself after `maxDurationMs` if no stop ever arrives.
 */
export class Recordings {
  private readonly stops = new Map<ProfileName, URL>();
  private readonly missing = new Map<RecordingName, RecordingReason>();
  private readonly bodies = new Map<RecordingName, Uint8Array>();
  private readonly names: readonly RecordingName[];
  constructor(private readonly options: RecordingOptions) {
    this.names = chosenRecordings(options.choice);
  }
  /** Whether this run chose any recording; a run that chose none gets no report. */
  get chosen(): boolean {
    return this.names.length > 0;
  }
  async start(maxDurationMs: number, signal: AbortSignal): Promise<void> {
    const profiles = PROFILE_NAMES.filter((name) => this.names.includes(name));
    await Promise.all(profiles.map((name) => this.startOne(name, maxDurationMs, signal)));
  }
  /** Whether the run has a heap snapshot still to take. */
  get wantsSnapshot(): boolean {
    return this.names.includes('heapSnapshot');
  }
  /** Taken after the load and the cooldown. There is nothing to start, so nothing to stop. */
  async snapshot(timeoutMs: number, signal: AbortSignal, discard?: RecordingReason): Promise<void> {
    if (!this.wantsSnapshot) return;
    if (discard) return void this.missing.set('heapSnapshot', discard);
    const { pathKey, maximumBytes } = RECORDINGS.heapSnapshot;
    const path = this.options.paths?.[pathKey];
    const url = path === undefined ? null : recordingUrl(this.options.target, path);
    if (!url) return void this.missing.set('heapSnapshot', 'not_configured');
    const reply = await post({ ...this.call(url, timeoutMs, signal), maximumBytes, compress: true });
    if (reply.ok) this.bodies.set('heapSnapshot', reply.body);
    else this.missing.set('heapSnapshot', reply.reason);
  }
  private async startOne(name: ProfileName, maxDurationMs: number, signal: AbortSignal): Promise<void> {
    const path = this.options.paths?.[RECORDINGS[name].pathKey];
    const start = path === undefined ? null : recordingUrl(this.options.target, path, 'start');
    const stop = path === undefined ? null : recordingUrl(this.options.target, path, 'stop');
    if (!start || !stop) return void this.missing.set(name, 'not_configured');
    const reply = await post({
      ...this.call(start, START_TIMEOUT_MS, signal),
      body: { maxDurationMs: Math.max(1000, Math.floor(maxDurationMs)), ...RECORDINGS[name].sampling },
      maximumBytes: 0,
    });
    // A start whose reply was lost may still be running, so it is stopped like any other.
    if (reply.ok || reply.reason === 'timeout') this.stops.set(name, stop);
    if (!reply.ok) this.missing.set(name, reply.reason);
  }
  /** Fetches every started recording; with no time or a cancelled run it only frees the service. */
  async stop(timeoutMs: number, signal: AbortSignal, discard?: RecordingReason): Promise<void> {
    const started = [...this.stops];
    this.stops.clear();
    await Promise.all(
      started.map(async ([name, url]) => {
        const keep = !discard && !this.missing.has(name);
        const reply = await post({
          ...this.call(url, keep ? timeoutMs : Math.min(timeoutMs, DISCARD_TIMEOUT_MS), signal),
          maximumBytes: keep ? RECORDINGS[name].maximumBytes : 0,
        });
        if (this.missing.has(name)) return;
        if (discard) this.missing.set(name, discard);
        else if (reply.ok) this.bodies.set(name, reply.body);
        else this.missing.set(name, reply.reason);
      }),
    );
  }
  private call(url: URL, timeoutMs: number, signal: AbortSignal) {
    return { url, timeoutMs, signal, ...(this.options.fetch ? { fetch: this.options.fetch } : {}) };
  }
  recorded(): readonly Recorded[] {
    return this.names.flatMap((name) => {
      const content = this.bodies.get(name);
      return content ? [{ name, content }] : [];
    });
  }
  report(): RecordingsReport {
    const recordings = this.names.map((name): RecordingOutcome => {
      const content = this.bodies.get(name);
      return content
        ? { name, status: 'recorded', reason: null, bytes: content.byteLength }
        : { name, status: 'missing', reason: this.missing.get(name) ?? 'no_time', bytes: null };
    });
    const pprof = this.recorded().some(
      ({ name, content }) => recordingFormat(recordingFile(name, content).kind) === 'pprof',
    );
    return { format: 'beetle-recordings', version: 1, profileFormat: pprof ? 'pprof' : 'v8', recordings };
  }
}
