import type { CompiledInput } from '../input/index.js';
import type { JournalScope } from '../control/index.js';
import { startTargetSampling } from '../target-sampling/index.js';
import type { TargetSamplingOwner, TargetSamplingReport } from '../target-sampling/index.js';
import { TargetArchive } from '../target-archive/index.js';
import type { TargetArchivePrefix } from '../target-archive/index.js';
import { AttemptError } from './types.js';
import { Recordings } from '../recordings/index.js';
import type { RecordingChoice } from '@beetle/contracts/recordings';
import type { EngineResult, Offer } from '@beetle/contracts';
import type { Artifacts } from '../artifact-custody/index.js';
import type { AttemptFence } from '../lifecycle/index.js';
export { recordingBytes } from '@beetle/contracts/recordings';

interface Input {
  readonly suite: CompiledInput['suite'];
  readonly directory: string;
  readonly uid: number;
  readonly scope: JournalScope;
  readonly allowance: number;
  readonly signal: AbortSignal;
  readonly wall: () => number;
  readonly check: () => void;
  readonly recording: RecordingRun;
}
/** Decision 084: the run's choice, and the time left for this attempt. */
interface RecordingRun {
  readonly choice: RecordingChoice | undefined;
  readonly deadlineMs: number;
  readonly remaining: () => number;
  readonly cancelled: () => boolean;
}
export function recordingRun(
  offer: { readonly recordings?: Offer['recordings'] },
  compiled: CompiledInput,
  fence: AttemptFence,
  cancellation: AbortSignal | undefined,
): RecordingRun {
  return {
    choice: offer.recordings,
    deadlineMs: compiled.attempt.deadlineMs,
    remaining: () => fence.lifetimeRemaining(),
    cancelled: () => cancellation?.aborted === true,
  };
}
/** A stop leaves at least this for collection and publication. */
const STOP_RESERVE_MS = 15_000;
const STOP_TIMEOUT_MS = 60_000;
/** A snapshot pauses the service while it is written and is far larger than a profile. */
const SNAPSHOT_TIMEOUT_MS = 120_000;
/** The service's own end is this long after the load's upper bound. */
const RECORDING_MARGIN_MS = 120_000;
const NEVER = new AbortController().signal;
/** Target sampling, its serial archive and the profiles share one cleanup/collection owner. */
export class AttemptTarget {
  private sampler: TargetSamplingOwner | undefined;
  private archive: TargetArchive | undefined;
  private input: Input | undefined;
  private recording: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private failed = false;
  private fault: AttemptError | undefined;
  private reportValue: TargetSamplingReport | undefined;
  private recorder: Recordings | undefined;
  /**
   * The profiles the run chose and what became of each; nothing when it chose none. They count
   * against the run's output limit, which the agent checks, not against a phase's.
   */
  async writeRecordings(artifacts: Artifacts): Promise<EngineResult['artifacts']> {
    const written: EngineResult['artifacts'] = [];
    if (!this.recorder) return written;
    for (const { name, content } of this.recorder.recorded()) written.push(await artifacts.recording(name, content));
    written.push(await artifacts.recordings(this.recorder.report()));
    return written;
  }
  get failure(): AttemptError | undefined {
    return this.fault;
  }
  get started(): boolean {
    return this.input !== undefined;
  }
  private readonly view = {
    recent: (limit: number) => this.sampler!.recent(limit),
    archivePrefix: () => this.completedPrefix(),
  };
  get source() {
    return this.sampler ? this.view : undefined;
  }
  get report(): TargetSamplingReport | undefined {
    return this.reportValue;
  }
  get bytes(): number {
    return this.archive?.bytes ?? 0;
  }
  get quiescence(): 'confirmed' | 'failed' {
    return this.failed || this.archive?.quiescence === 'failed' ? 'failed' : 'confirmed';
  }
  completedPrefix(): TargetArchivePrefix | undefined {
    return this.archive?.completedPrefix();
  }
  syncPrefix(): Promise<void> {
    if (!this.archive) throw new AttemptError('artifact');
    return this.archive.syncPrefix();
  }
  async start(input: Input): Promise<void> {
    const recorder = new Recordings({
      target: input.suite.target,
      paths: input.suite.recordings,
      choice: input.recording.choice,
    });
    if (!input.suite.targetSampling && !recorder.chosen) return;
    if (this.input) throw new AttemptError('execution');
    this.input = input;
    if (recorder.chosen) this.recorder = recorder;
    await this.startSampling(input);
    const bound = input.suite.loadPlan.execution.upperBoundMs + RECORDING_MARGIN_MS;
    await this.recorder?.start(Math.min(bound, input.recording.deadlineMs - input.wall()), input.signal);
  }
  private async startSampling(input: Input): Promise<void> {
    if (!input.suite.targetSampling) return;
    try {
      this.sampler = await startTargetSampling({
        target: input.suite.target,
        config: input.suite.targetSampling,
        signal: input.signal,
        wall: input.wall,
        ...(input.allowance
          ? {
              record: async (sample) => {
                // Pre-measure samples stay in the sampler. Once recording starts, hold any
                // unretained observation behind its initial snapshot; no second sample queues.
                if (!this.recording) return;
                try {
                  await this.recording;
                  await this.archive!.append(sample);
                } catch (error) {
                  this.fail(error, 'artifact');
                }
              },
            }
          : {}),
      });
    } catch (error) {
      this.fail(error, 'cleanup');
    }
  }
  /** Called only after the execute transition: all archive bytes belong to execute. */
  startRecording(): Promise<void> {
    if (!this.input?.allowance || this.closing) return Promise.resolve();
    this.recording ??= Promise.resolve()
      .then(() => this.initializeArchive())
      .catch((error) => this.fail(error, 'artifact'));
    return this.recording;
  }
  private async initializeArchive(): Promise<void> {
    const input = this.input!;
    this.archive = await TargetArchive.create({
      directory: input.directory,
      uid: input.uid,
      scope: input.scope,
      intervalMs: input.suite.targetSampling!.intervalMs,
      allowance: input.allowance,
      check: input.check,
    });
    for (const sample of this.sampler!.recent(256)) await this.archive.append(sample);
  }
  /** Profiles are fetched before the cooldown readings, within what the attempt has left. */
  private async stopRecordings(): Promise<void> {
    const input = this.input;
    if (!this.recorder || !input) return;
    const cooldown = input.suite.targetSampling?.cooldownMs ?? 0;
    let remaining = 0;
    try {
      remaining = input.recording.remaining() - cooldown - STOP_RESERVE_MS;
    } catch {
      // A stopped attempt has no time left; the recordings are only discarded.
    }
    const timeout = Math.min(STOP_TIMEOUT_MS, remaining);
    const discard = input.recording.cancelled() ? 'cancelled' : timeout < 1000 ? 'no_time' : undefined;
    await this.recorder.stop(discard ? STOP_TIMEOUT_MS : timeout, discard ? NEVER : input.signal, discard);
  }
  /** The snapshot comes last, with whatever time the attempt has left. */
  private async takeSnapshot(): Promise<void> {
    const input = this.input;
    if (!this.recorder?.wantsSnapshot || !input) return;
    let remaining = 0;
    try {
      remaining = input.recording.remaining() - STOP_RESERVE_MS;
    } catch {
      // A stopped attempt takes no snapshot.
    }
    const timeout = Math.min(SNAPSHOT_TIMEOUT_MS, remaining);
    const discard = input.recording.cancelled() ? 'cancelled' : timeout < 1000 ? 'no_time' : undefined;
    await this.recorder.snapshot(timeout, input.signal, discard);
  }
  async finish(): Promise<void> {
    await this.stopRecordings();
    try {
      this.reportValue = await this.sampler?.finish();
      await this.recording;
      await this.archive?.close();
    } catch (error) {
      this.fail(error, 'cleanup');
    }
    await this.takeSnapshot();
  }
  private fail(error: unknown, fallback: 'artifact' | 'cleanup'): never {
    this.fault ??= error instanceof AttemptError ? error : new AttemptError(fallback);
    if (this.fault.reason === 'cleanup') this.failed = true;
    throw this.fault;
  }
  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      // An attempt that never reached collection still frees the service.
      await this.recorder?.stop(STOP_TIMEOUT_MS, NEVER, 'cancelled');
      // A sampler record can be waiting on archive initialization. Drain that exact
      // original before closing its file; a concurrent close would corrupt ownership.
      const sampled = await Promise.allSettled([this.sampler?.close(), this.recording]);
      const archived = await Promise.allSettled([this.archive?.close()]);
      if ([...sampled, ...archived].some((result) => result.status === 'rejected')) {
        this.failed = true;
        throw new AttemptError('cleanup');
      }
    });
    return this.closing;
  }
}
