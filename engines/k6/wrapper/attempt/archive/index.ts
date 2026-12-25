import { createHash, randomUUID } from 'node:crypto';
import type { Hash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { encodeJson } from '@beetle/contracts';
import type { EngineResult } from '@beetle/contracts';
import {
  historyRecordFrame,
  HISTORY_DATA_VERSION,
  HISTORY_DECODED_BYTES,
  HISTORY_WINDOW_BYTES,
} from '@beetle/contracts/history-record';
import type { MetricWindow } from '../../../aggregation/index.js';
import type { JournalScope } from '../../control/index.js';
import type { AttemptFence } from '../../lifecycle/index.js';
import { AttemptError } from '../types.js';
import { MetricFiles, names } from './files.js';
import type { Lane } from './files.js';
import type { ArchivePrefix } from './prefix.js';
import { P95Preview } from './p95-preview.js';
import { EndpointCopy } from './endpoints.js';
import type { EndpointRecording } from '@beetle/contracts/k6-live';
import type { RunHistorySummary } from '@beetle/contracts/api';
export type { ArchivePrefix } from './prefix.js';

const footerReserve = 1024;
/** Windows' part of what a reader decodes: it counts the header and the footer too. */
const decodedWindows = HISTORY_DECODED_BYTES - 8192;
const compress = promisify(gzip);
export interface ArchiveOptions {
  directory: string;
  uid: number;
  allowance: number;
  scope: JournalScope;
  fence: Pick<AttemptFence, 'check' | 'timestamp'>;
}
export interface ArchiveEvidence {
  readonly artifacts: readonly EngineResult['artifacts'][number][];
  readonly windows: number;
  readonly httpP95Preview?: RunHistorySummary['httpP95Preview'];
  readonly dataArtifactId: string;
  readonly indexArtifactId: string;
  readonly bytes: number;
  /** Present only when the history filled its space: the seconds from its start that it covers. */
  readonly keptMs?: number;
  /** Beside a full history only: every endpoint over the whole run (decision 097). */
  readonly endpoints?: EndpointRecording | undefined;
}
interface Position {
  bytes: number;
  hash: Hash;
}
/** Both members remain safely owned and charged, but one or more digests disagree. */
export class ArchiveDigestMismatch extends AttemptError {
  constructor() {
    super('artifact');
  }
}
class ArchiveBusy extends AttemptError {
  readonly code = 'busy';
  constructor() {
    super('artifact');
  }
}

/** One record in flight, two fixed files, constant-size indexing state. */
export class MetricArchive {
  private files: MetricFiles | undefined;
  private readonly dataId = randomUUID();
  private readonly indexId = randomUUID();
  private readonly positions: Record<Lane, Position> = {
    data: { bytes: 0, hash: createHash('sha256') },
    index: { bytes: 0, hash: createHash('sha256') },
  };
  private prefix: ArchivePrefix | undefined;
  private count = 0;
  /** What the windows weigh before gzip; no reader decodes more (decision 093). */
  private decoded = 0;
  private readonly p95Preview = new P95Preview();
  private readonly endpointCopy = new EndpointCopy();
  private through = -1;
  private from = -1;
  private full = false;
  private charged = 0;
  private ceiling: number;
  private collecting = false;
  private finishing = false;
  private active: Promise<unknown> | undefined;
  private closing: Promise<void> | undefined;
  private fenced = false;
  private poisoned = false;
  private sealed: ArchiveEvidence | undefined;
  private fault: AttemptError | undefined;
  private constructor(private readonly options: ArchiveOptions) {
    this.ceiling = options.allowance;
  }
  static async create(options: ArchiveOptions): Promise<MetricArchive> {
    const captured = Object.freeze({
      directory: options.directory,
      uid: options.uid,
      allowance: options.allowance,
      scope: Object.freeze({ ...options.scope }),
      fence: Object.freeze({
        check: options.fence.check.bind(options.fence),
        timestamp: options.fence.timestamp.bind(options.fence),
      }),
    });
    if (!Number.isSafeInteger(captured.allowance) || captured.allowance < 65536 || captured.allowance > 268435456)
      throw new AttemptError('output_limit');
    const owner = new MetricArchive(captured);
    try {
      await owner.initialize();
      return owner;
    } catch (error) {
      await owner.close();
      throw error;
    }
  }
  get bytes(): number {
    return this.positions.data.bytes + this.positions.index.bytes;
  }
  /** Advisory completed bytes, not a sealed artifact or a durability receipt. */
  completedPrefix(): ArchivePrefix | undefined {
    try {
      this.check();
      return this.collecting || this.finishing ? undefined : this.prefix;
    } catch {
      return undefined;
    }
  }
  async syncPrefix(check: () => void): Promise<void> {
    check();
    this.check();
    await this.files!.sync('data');
    check();
    await this.files!.sync('index');
  }
  get failure(): AttemptError | undefined {
    return this.fault;
  }
  beginCollection(allowance: number): void {
    this.check();
    if (this.active) throw new ArchiveBusy();
    if (
      this.collecting ||
      !Number.isSafeInteger(allowance) ||
      !Number.isSafeInteger(this.charged + allowance) ||
      allowance < footerReserve
    )
      throw new AttemptError('output_limit');
    this.collecting = true;
    this.ceiling = Math.min(this.ceiling, this.charged + allowance);
  }
  get quiescence(): 'confirmed' | 'failed' {
    return this.files?.quiescence ?? 'confirmed';
  }
  private check(): void {
    this.options.fence.check();
    if (this.fenced || this.poisoned || this.sealed) throw this.failure ?? new AttemptError('artifact');
  }
  private record(value: unknown, maximum: number): Buffer {
    try {
      return Buffer.from(encodeJson(value, maximum - 1) + '\n');
    } catch {
      throw new AttemptError('output_limit');
    }
  }
  private async initialize(): Promise<void> {
    this.files = await MetricFiles.create({
      root: this.options.directory,
      uid: this.options.uid,
      check: () => this.check(),
    });
    for (const lane of ['data', 'index'] as const) {
      await this.write(
        lane,
        this.record(
          {
            format: lane === 'data' ? 'beetle-k6-metric-windows' : 'beetle-k6-metric-index',
            version: lane === 'data' ? HISTORY_DATA_VERSION : 1,
            scope: this.options.scope,
            dataArtifactId: this.dataId,
          },
          1024,
        ),
      );
    }
  }
  private reserve(bytes: number, final = false): void {
    const next = this.charged + bytes;
    if (!Number.isSafeInteger(next) || next + (final ? 0 : footerReserve) > this.ceiling)
      throw new AttemptError('output_limit');
    this.charged = next;
  }
  private async write(lane: Lane, bytes: Uint8Array, final = false): Promise<void> {
    this.reserve(bytes.byteLength, final);
    await this.files!.append(lane, bytes);
    this.positions[lane].hash.update(bytes);
    this.positions[lane].bytes += bytes.byteLength;
  }
  private run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active) return Promise.reject(new ArchiveBusy());
    const original = Promise.resolve()
      .then(() => {
        this.check();
        return work();
      })
      .catch((error) => {
        this.poisoned = true;
        this.fault = error instanceof AttemptError ? error : new AttemptError('artifact');
        throw this.failure;
      })
      .finally(() => {
        this.active = undefined;
      });
    this.active = original;
    return original;
  }
  /** One window as its data record, gzipped off the event loop so reading k6's metrics goes on meanwhile. */
  private async dataRecord(sequence: number, window: MetricWindow) {
    const line = this.record({ kind: 'window', sequence, window }, HISTORY_WINDOW_BYTES);
    const data = historyRecordFrame(await compress(line));
    if (data.byteLength > HISTORY_WINDOW_BYTES) throw new AttemptError('output_limit');
    return { data, decoded: line.byteLength };
  }
  /** Stored bytes against the run's share, and decoded ones against what a reader takes. */
  private fits(stored: number, decoded: number): boolean {
    return this.charged + stored + footerReserve <= this.ceiling && this.decoded + decoded <= decodedWindows;
  }
  /** A window that does not fit ends the history there; the run and its totals carry on. */
  append(window: MetricWindow): Promise<void> {
    return this.run(async () => {
      const { startTimeMs: start, endTimeMs: end } = window;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        start < this.through ||
        end - start !== 1000
      )
        throw new AttemptError('artifact');
      this.endpointCopy.add(window);
      if (this.full) return;
      if (this.count === 65536) throw new AttemptError('output_limit');
      const sequence = this.count + 1;
      const { data, decoded } = await this.dataRecord(sequence, window);
      const index = this.record(
        { sequence, startTimeMs: start, endTimeMs: end, offset: this.positions.data.bytes, length: data.byteLength },
        256,
      );
      if (!this.fits(data.byteLength + index.byteLength, decoded)) {
        this.full = true;
        return;
      }
      await this.write('data', data);
      await this.write('index', index);
      this.decoded += decoded;
      this.count = sequence;
      this.from = sequence === 1 ? start : this.from;
      this.through = end;
      this.p95Preview.accept(window);
      const file = <L extends Lane>(lane: L) =>
        Object.freeze({
          artifactId: lane === 'data' ? this.dataId : this.indexId,
          relativePath: names[lane],
          bytes: this.positions[lane].bytes,
          sha256: this.positions[lane].hash.copy().digest('hex'),
        });
      this.prefix = Object.freeze({
        scope: this.options.scope,
        windows: sequence,
        endTimeMs: end,
        data: file('data'),
        index: file('index'),
      });
    });
  }
  finish(): Promise<ArchiveEvidence> {
    if (this.sealed) return Promise.resolve(this.sealed);
    if (this.active) return Promise.reject(new ArchiveBusy());
    this.finishing = true;
    return this.run(async () => {
      await this.write('data', this.record({ kind: 'end', windows: this.count }, 256), true);
      const dataSha256 = this.positions.data.hash.copy().digest('hex');
      await this.write(
        'index',
        this.record({ kind: 'end', windows: this.count, dataBytes: this.positions.data.bytes, dataSha256 }, 256),
        true,
      );
      await this.verifyArchive();
      this.sealed = Object.freeze({
        windows: this.count,
        // A preview of part of the run would read as the whole run's shape, so a cut history has none.
        ...(this.full
          ? { keptMs: this.count ? this.through - this.from : 0, endpoints: this.endpointCopy.recording() }
          : { httpP95Preview: this.p95Preview.finish() }),
        dataArtifactId: this.dataId,
        indexArtifactId: this.indexId,
        bytes: this.bytes,
        artifacts: Object.freeze(this.descriptors()),
      });
      return this.sealed;
    });
  }
  private async verifyArchive(): Promise<void> {
    const stats = new Map<Lane, BigIntStats>();
    let matches = true;
    for (const lane of ['data', 'index'] as const) {
      const checked = await this.files!.verify(lane, {
        bytes: this.positions[lane].bytes,
        sha256: this.positions[lane].hash.copy().digest('hex'),
      });
      stats.set(lane, checked.stat);
      matches = matches && checked.digestMatches;
    }
    await this.files!.syncParent();
    await this.files!.close();
    await this.files!.verifyNames(stats);
    this.check();
    if (!matches) throw new ArchiveDigestMismatch();
  }
  private descriptors(): EngineResult['artifacts'] {
    return (['data', 'index'] as const).map((lane) =>
      Object.freeze({
        artifactId: lane === 'data' ? this.dataId : this.indexId,
        kind: lane === 'data' ? 'metric-windows' : 'metric-index',
        relativePath: names[lane],
        bytes: this.positions[lane].bytes,
        sha256: this.positions[lane].hash.copy().digest('hex'),
        sealedAt: this.options.fence.timestamp(),
      }),
    );
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.fenced = true;
    this.closing = Promise.resolve().then(async () => {
      await Promise.allSettled([this.active]);
      await this.files?.close();
    });
    return this.closing;
  }
}
