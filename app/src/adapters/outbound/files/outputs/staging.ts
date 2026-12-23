import type { OutputBinding } from '../../../../domain/output-owner/index.js';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { OutputByteError } from '../../../../ports/output-bytes.js';
import type {
  OutputByteStore,
  OutputFileContext,
  OutputFileJob,
  OutputFileRecord,
  OutputFileReceipt,
} from '../../../../ports/output-bytes.js';
import { nativePort, pinRoots } from '../custody/index.js';
import type { NativePort, Roots } from '../custody/index.js';
import { openOutputLease } from './lease.js';
import type { OutputLease } from './lease.js';
import { fields, record, token, chunk } from './capture.js';
import { FileJob } from './job.js';
import { prepare, append, discard } from './mutations.js';
import { fail, safeError } from './errors.js';

export interface StagingOptions {
  stagingRoot: string;
  publishedRoot: string;
  leasePath: string;
  createLease: boolean;
  /** Decision 038: ctime bound of the settled data move; absent when this home never moved. */
  movedAtNs?: bigint;
}
/** Private native/clock fault seam; production callers pass none. */
export interface StagingSeam {
  nativePort: NativePort;
  clock?: () => number;
}
/** `shared` admits readers of one token beside each other; every other claim holds the token alone. */
export type Claim = (input: unknown, access?: 'shared') => OutputFileRecord<OutputBinding>;
export type Capture<T> = (job: FileJob<unknown>, claim: Claim) => () => Promise<T>;
let processOwner: LocalStaging | undefined;
/** One namespace owner per process, whichever store holds it; released by its close. */
export function ownProcess(owner: LocalStaging): boolean {
  if (processOwner) return false;
  processOwner = owner;
  return true;
}

/** Who holds each token: one job alone, or any number of readers. */
class Tokens {
  private readonly held = new Map<string, { shared: boolean; jobs: Set<FileJob<unknown>> }>();
  take(key: string, job: FileJob<unknown>, shared: boolean): void {
    const holder = this.held.get(key);
    if (holder && !(shared && holder.shared)) fail('busy');
    job.token = key;
    if (holder) holder.jobs.add(job);
    else this.held.set(key, { shared, jobs: new Set([job]) });
  }
  release(job: FileJob<unknown>): void {
    const holder = job.token ? this.held.get(job.token) : undefined;
    if (holder?.jobs.delete(job) && holder.jobs.size === 0) this.held.delete(job.token!);
  }
}

/**
 * The local half of every output byte store: the namespace lease, pinned sibling roots, job
 * admission (two originals; one per token, except that reads of a token share it), and resumable staging (`prepare` for transferring
 * records and `append`). Publication, published reads and removal belong to the subclass:
 * the local file store, or a remote store that publishes staged bytes elsewhere.
 */
export class LocalStaging {
  protected roots!: Roots;
  protected movedAtNs: bigint | undefined;
  private lease?: OutputLease;
  private port!: NativePort;
  private clock!: () => number;
  private readonly jobs = new Set<FileJob<unknown>>();
  private readonly tokens = new Tokens();
  private paced?: FileJob<unknown> | undefined;
  private fenced = false;
  private broken = false;
  private closing?: Promise<void>;
  async initialize(options: StagingOptions, seam?: StagingSeam): Promise<void> {
    try {
      const { stagingRoot, publishedRoot, leasePath, createLease, movedAtNs } = captureOptions(options);
      this.movedAtNs = movedAtNs;
      this.lease = await openOutputLease({ path: leasePath as string, create: createLease });
      this.port = seam?.nativePort ?? nativePort;
      this.clock = seam?.clock ?? (() => performance.now());
      this.roots = await pinRoots(this.port, stagingRoot as string, publishedRoot as string);
      await this.lease.check();
    } catch (error) {
      if (safeError(error).code === 'cleanup') this.broken = true;
      try {
        await this.close();
      } catch {
        fail('cleanup');
      }
      throw safeError(error);
    }
  }
  private done(job: FileJob<unknown>): void {
    this.jobs.delete(job);
    if (this.paced === job) this.paced = undefined;
    this.tokens.release(job);
  }
  private stop(): void {
    this.fenced = true;
    for (const job of this.jobs) job.policy.controller.abort();
  }
  /** Admits one job: global and per-token credits are reserved before any input is read. */
  protected run<T>(context: OutputFileContext, capture: Capture<T>, paced = false): OutputFileJob<T> {
    // A paced read holds its place for as long as its client takes, so it does not count against the two.
    const beside = paced && !this.paced;
    const full = !beside && this.jobs.size - (this.paced ? 1 : 0) >= 2;
    if (this.fenced || full) return this.refused(this.fenced ? 'closed' : 'busy');
    const job = new FileJob<T>({
      port: this.port,
      roots: this.roots,
      lease: this.lease!,
      clock: this.clock,
      done: (owner) => this.done(owner),
      broken: () => {
        this.broken = true;
        this.stop();
      },
    });
    this.jobs.add(job as FileJob<unknown>);
    if (beside) this.paced = job as FileJob<unknown>;
    try {
      const work = capture(job as FileJob<unknown>, (input, access) => {
        const key = token(input);
        this.tokens.take(key, job as FileJob<unknown>, access === 'shared');
        const value = record(input);
        if (value.artifact.token !== key) fail('invalid_input');
        return value;
      });
      job.capture(context);
      job.start(work);
    } catch (error) {
      job.refuse(error);
    }
    return job;
  }
  private refused<T>(code: 'closed' | 'busy'): OutputFileJob<T> {
    return { result: Promise.reject(new OutputByteError(code)), settled: Promise.resolve() };
  }
  /** Staging only: a transferring record. Later phases are the publishing store's. */
  prepare(input: OutputFileRecord<OutputBinding>, context: OutputFileContext): OutputFileJob<OutputFileReceipt> {
    return this.run(context, (job, claim) => {
      const value = claim(input);
      if (value.artifact.phase !== 'transferring') fail('invalid_input');
      return () => prepare(job, this.roots, value);
    });
  }
  append(
    input: Parameters<OutputByteStore<OutputBinding>['append']>[0],
    context: OutputFileContext,
  ): OutputFileJob<OutputFileReceipt> {
    return this.run(context, (job, claim) => {
      const request = fields(input, ['record', 'offset', 'bytes']);
      const value = claim(request.record);
      const bytes = chunk(request.bytes);
      if (typeof request.offset !== 'number' || !Number.isSafeInteger(request.offset) || request.offset < 0)
        fail('invalid_input');
      const offset = request.offset;
      return () => append(job, this.roots, value, { offset, bytes });
    });
  }
  discard(input: OutputFileRecord<OutputBinding>, context: OutputFileContext): OutputFileJob<void> {
    return this.run(context, (job, claim) => {
      const value = claim(input);
      return () => discard(job, this.roots, value);
    });
  }
  /** Fences admission synchronously, drains every job, then closes the lease last. */
  close(): Promise<void> {
    this.stop();
    this.closing ??= this.drain();
    return this.closing;
  }
  protected async drain(): Promise<void> {
    await Promise.allSettled([...this.jobs].map((job) => job.result));
    if (this.broken) fail('cleanup');
    try {
      await this.lease?.close();
    } catch (error) {
      this.broken = true;
      throw safeError(error);
    }
    if (processOwner === this) processOwner = undefined;
  }
}
function captureOptions(options: StagingOptions): StagingOptions {
  const captured = fields(options, optionNames(options));
  const { stagingRoot, publishedRoot, leasePath, createLease, movedAtNs } = captured;
  if ('movedAtNs' in captured && !(typeof movedAtNs === 'bigint' && movedAtNs > 0n)) fail('invalid_input');
  if (![stagingRoot, publishedRoot, leasePath].every((value) => typeof value === 'string')) fail('invalid_input');
  if (typeof createLease !== 'boolean') fail('invalid_input');
  if (
    dirname(stagingRoot as string) !== dirname(leasePath as string) ||
    dirname(publishedRoot as string) !== dirname(leasePath as string)
  )
    fail('invalid_input');
  return captured as unknown as StagingOptions;
}
/** The move bound is the one optional field (decision 038). */
function optionNames(options: unknown): string[] {
  const names = ['stagingRoot', 'publishedRoot', 'leasePath', 'createLease'];
  const moved = options !== null && typeof options === 'object' && Object.hasOwn(options, 'movedAtNs');
  return moved ? [...names, 'movedAtNs'] : names;
}
