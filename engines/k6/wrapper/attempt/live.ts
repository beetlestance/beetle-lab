import { createHash } from 'node:crypto';
import { createK6LiveApproval, k6LiveSubset } from '@beetle/contracts/k6-live';
import type { K6LiveAssignment } from '@beetle/contracts/k6-live';
import type { LiveMetricScope, LiveMetricArchivePrefix } from '@beetle/contracts/api';
import { MAILBOX_BYTES } from '@beetle/contracts/live-mailbox';
import type { MetricWindow } from '../../aggregation/index.js';
import type { CompiledInput } from '../input/index.js';
import { createLiveMetricPublisher } from '../live/index.js';
import type { LiveMetricPublisher, LiveTargetSource } from '../live/index.js';
import { createMailboxSink, NativeMailboxError, openNativeMailbox } from '../live-mailbox/index.js';
import type { MailboxFile, MailboxSink } from '../live-mailbox/index.js';
import { CHECKPOINT_ALLOWANCE, HistoryCheckpoint } from './history-checkpoint.js';
import type { MetricArchive } from './archive/index.js';
import type { AttemptTarget } from './target.js';
import type { ExecutionClock } from '../execution/index.js';

import type { AttemptLiveState } from './types.js';

interface Input {
  readonly assignment: K6LiveAssignment;
  readonly suite: CompiledInput['suite'];
  readonly scope: LiveMetricScope;
  readonly uid: number;
  readonly maximumBytes: number;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly clock: ExecutionClock;
  /** Running target sampler; its interval is taken from the approval, not from this source. */
  readonly target?: Pick<LiveTargetSource, 'recent' | 'archivePrefix'>;
  readonly archivePrefix?: () => LiveMetricArchivePrefix | undefined;
  readonly checkpoint?: {
    readonly root: string;
    readonly sync: (target: boolean, check: () => void) => Promise<unknown>;
  };
}
const hash = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
/** Trusted default subset is derived from the same approved catalogue as the parser. */
export function attemptLiveSubset(suite: CompiledInput['suite']) {
  return k6LiveSubset(suite);
}
/** Advisory failures disable publication; failed original cleanup still blocks sealing. */
export class AttemptLive {
  private publisher: LiveMetricPublisher | undefined;
  private checkpoint: HistoryCheckpoint | undefined;
  private checkpointClosing = false;
  private history: (() => LiveMetricArchivePrefix | undefined) | undefined;
  private sink: MailboxSink | undefined;
  private file: MailboxFile | undefined;
  private failedOwner: MailboxFile | undefined;
  private facts: AttemptLiveState = { status: 'disabled', reason: null, producedBytes: 0, quiescence: 'confirmed' };
  private started: Promise<void> | undefined;
  private starting: Promise<void> | undefined;
  private closing: Promise<AttemptLiveState> | undefined;
  state(): AttemptLiveState {
    const publisher = this.publisher?.state();
    return Object.freeze({
      ...this.facts,
      producedBytes:
        this.facts.producedBytes + (this.sink?.state().chargedBytes ?? 0) + (this.checkpoint?.chargedBytes ?? 0),
      ...(publisher?.reason ? { status: 'unavailable' as const, reason: publisher.reason } : {}),
    });
  }
  start(input: Input, open: typeof openNativeMailbox = openNativeMailbox): Promise<void> {
    if (this.started) return this.started;
    if (this.closing) return Promise.resolve();
    this.facts = { status: 'unavailable', reason: 'setup', producedBytes: 0, quiescence: 'unknown' };
    this.starting = Promise.resolve().then(() => this.initialize(input, open));
    this.started = this.starting.then(async () => {
      if (!this.publisher && !this.checkpoint) await this.close();
    });
    return this.started;
  }
  private async initialize(input: Input, open: typeof openNativeMailbox): Promise<void> {
    if (this.closing || input.signal.aborted) return;
    try {
      const approval = createK6LiveApproval({
        source: input.suite,
        scope: input.scope,
        assignment: input.assignment,
        hash,
      });
      const checkpointBytes = this.startCheckpoint(input, approval);
      const mailboxBytes = input.maximumBytes - checkpointBytes;
      if (mailboxBytes <= MAILBOX_BYTES + 512) throw new Error('quota');
      this.facts = { ...this.facts, producedBytes: MAILBOX_BYTES };
      this.file = await open({ uid: input.uid, signal: input.signal });
      if (this.closing) return;
      this.sink = createMailboxSink({ file: this.file, hash, maximumProducedBytes: mailboxBytes - MAILBOX_BYTES });
      const { targetIntervalMs, ...frame } = approval;
      const target = targetSource(input.target, targetIntervalMs);
      this.publisher = createLiveMetricPublisher({
        ...frame,
        ...(target ? { target } : {}),
        ...(input.archivePrefix ? { archivePrefix: input.archivePrefix } : {}),
        hash,
        timeoutMs: input.timeoutMs,
        maximumProducedBytes: mailboxBytes - MAILBOX_BYTES,
        sink: this.sink,
        signal: input.signal,
        clock: input.clock,
      });
      this.facts = { ...this.facts, status: 'open', reason: null };
    } catch (error) {
      if (error instanceof NativeMailboxError) this.failedOwner = error.owner;
      this.facts = { ...this.facts, status: 'unavailable', reason: 'setup' };
    }
  }
  private startCheckpoint(input: Input, approval: ReturnType<typeof createK6LiveApproval>): number {
    if (this.checkpointClosing || !input.checkpoint || input.maximumBytes <= MAILBOX_BYTES + 512 + CHECKPOINT_ALLOWANCE)
      return 0;
    this.history = () => checkpointPrefix(input);
    this.checkpoint = new HistoryCheckpoint({
      root: input.checkpoint.root,
      uid: input.uid,
      approval,
      signal: input.signal,
      monotonic: input.clock.monotonic,
      sync: input.checkpoint.sync,
    });
    return CHECKPOINT_ALLOWANCE;
  }
  accept(window: MetricWindow): void {
    if (this.closing) return;
    this.publisher?.accept(window);
    if (!this.checkpoint) return;
    const prefix = this.history?.();
    if (prefix) void this.checkpoint.publish(prefix);
  }
  /** k6 has exited; what follows, such as the target's cooldown, sends no load. */
  loadEnded(): void {
    if (!this.closing) this.file?.loadEnded?.();
  }
  closeCheckpoint(): Promise<void> | undefined {
    this.checkpointClosing = true;
    return this.checkpoint?.close();
  }
  close(): Promise<AttemptLiveState> {
    this.closing ??= Promise.resolve().then(() => this.finish());
    return this.closing;
  }
  private async closeOriginals(): Promise<void> {
    await this.starting;
    try {
      await this.closeMailbox();
    } finally {
      await this.closeCheckpoint();
    }
  }
  private async closeMailbox(): Promise<void> {
    const publisher = await this.publisher?.stop();
    if (publisher?.quiescence === 'failed') throw new Error('cleanup');
    if (!this.publisher) await (this.sink?.close() ?? this.file?.close());
    if (this.failedOwner) throw new Error('cleanup');
  }
  private async finish(): Promise<AttemptLiveState> {
    try {
      await this.closeOriginals();
      this.facts = {
        ...this.facts,
        status: this.facts.status === 'disabled' ? 'disabled' : this.facts.reason ? 'unavailable' : 'closed',
        quiescence: 'confirmed',
      };
    } catch {
      this.facts = { ...this.facts, status: 'unavailable', reason: 'cleanup', quiescence: 'failed' };
    }
    return this.state();
  }
}

function targetSource(target: Input['target'], intervalMs: number | null): LiveTargetSource | undefined {
  if (!target || intervalMs === null) return undefined;
  return {
    intervalMs,
    recent: target.recent.bind(target),
    ...(target.archivePrefix ? { archivePrefix: target.archivePrefix.bind(target) } : {}),
  };
}

function checkpointPrefix(input: Input): LiveMetricArchivePrefix | undefined {
  const prefix = input.archivePrefix?.();
  if (!prefix) return undefined;
  const target = input.target?.archivePrefix?.();
  return target ? { ...prefix, target } : prefix;
}

export async function syncHistory(
  archive: MetricArchive,
  target: AttemptTarget,
  includeTarget: boolean,
  check: () => void,
): Promise<void> {
  await archive.syncPrefix(check);
  check();
  if (includeTarget) await target.syncPrefix();
}
