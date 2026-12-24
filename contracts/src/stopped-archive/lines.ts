import {
  decodeHistoryRecord,
  HistoryRecords,
  HISTORY_DECODED_BYTES,
  HISTORY_WINDOW_BYTES,
} from '../history-record/index.js';
import type { HistoryRecord } from '../history-record/index.js';
import { ArchiveScanError } from './types.js';
import type { ArchiveHasher, ArchiveHasherFactory, ArchiveLane, RangeSource } from './types.js';

/** One bounded record plus a 64 KiB read buffer; never reads beyond the captured extent. */
export class PrefixLines {
  private readonly buffer = new Uint8Array(65536);
  private readonly records: HistoryRecords;
  private readonly capacity: number;
  private calls = 0;
  private readonly hash: ArchiveHasher;
  private position = 0;
  private offset = 0;
  private available = 0;
  private consumed = 0;
  private decoded = 0;
  constructor(
    private readonly source: RangeSource,
    hasher: ArchiveHasherFactory,
    private readonly lane: ArchiveLane,
    private readonly expected: { bytes: number; sha256: string },
  ) {
    this.hash = hasher();
    this.capacity = lane === 'data' ? HISTORY_WINDOW_BYTES : lane === 'target' ? 16384 : 1024;
    this.records = new HistoryRecords(this.capacity);
  }
  /** `bytes` and `offset` are of the stored record, as the index counts them. */
  async next(maximum: number): Promise<{ value: unknown; bytes: number; offset: number } | undefined> {
    this.checkMaximum(maximum);
    while (true) {
      if (!(await this.refill())) {
        if (this.records.pending) throw new ArchiveScanError('integrity');
        return undefined;
      }
      const record = this.cut(maximum);
      if (!record) continue;
      const offset = this.consumed;
      this.consumed += record.bytes;
      return { value: await this.value(record), bytes: record.bytes, offset };
    }
  }
  private cut(maximum: number): HistoryRecord | undefined {
    try {
      const next = this.records.take(this.buffer.subarray(0, this.available), this.offset, maximum);
      this.offset += next.used;
      return next.record;
    } catch {
      throw new ArchiveScanError('integrity');
    }
  }
  private async value(record: HistoryRecord): Promise<unknown> {
    const read = await decodeHistoryRecord(record).catch(() => {
      throw new ArchiveScanError('integrity');
    });
    this.decoded += read.decoded;
    if (this.decoded > HISTORY_DECODED_BYTES) throw new ArchiveScanError('integrity');
    return read.value;
  }
  private checkMaximum(maximum: number): void {
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > this.capacity)
      throw new ArchiveScanError('invalid_options');
  }
  private async refill(): Promise<boolean> {
    if (this.offset < this.available) return true;
    if (this.position === this.expected.bytes) return false;
    if (++this.calls > 4 * Math.ceil(this.expected.bytes / 65536) + 1024) throw new ArchiveScanError('integrity');
    this.available = await this.source.read(this.lane, this.buffer, this.position);
    this.offset = 0;
    this.position += this.available;
    this.hash.update(this.buffer.subarray(0, this.available));
    return true;
  }
  verify(): void {
    if (
      this.consumed !== this.expected.bytes ||
      this.offset !== this.available ||
      this.hash.digest() !== this.expected.sha256
    )
      throw new ArchiveScanError('integrity');
  }
}
