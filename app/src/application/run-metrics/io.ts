import { decodeHistoryRecord, HistoryRecords, HISTORY_DECODED_BYTES } from '@beetle/contracts/history-record';
import { OutputByteError } from '../../ports/output-bytes.js';
import type { OutputFileRecord, OutputByteStore } from '../../ports/output-bytes.js';
import { MetricReadError } from '../../ports/run-metrics.js';
import type { MetricDigest, MetricReadContext } from '../../ports/run-metrics.js';
import { fail } from './values.js';
export interface ReadOwner extends MetricReadContext {
  check(): void;
}
/** Decision 044: an external store that did not answer decided nothing about the archive. */
function storeUnavailable(reason: unknown): boolean {
  return reason instanceof OutputByteError && reason.code === 'unavailable';
}
export class ArchiveIO {
  constructor(
    private readonly bytes: Pick<OutputByteStore, 'read'>,
    private readonly createDigest: () => MetricDigest,
    private readonly owner: ReadOwner,
  ) {}
  async range(
    record: OutputFileRecord,
    start: number,
    endExclusive: number,
    consume: (bytes: Uint8Array) => Promise<void>,
    full = false,
  ): Promise<void> {
    this.owner.check();
    const hash = full ? this.createDigest() : undefined;
    let seen = 0;
    const job = this.bytes.read(
      {
        record,
        start,
        endExclusive,
        sink: {
          write: async (bytes) => {
            this.owner.check();
            if (bytes.byteLength > 65536 || seen + bytes.byteLength > endExclusive - start) return fail();
            seen += bytes.byteLength;
            hash?.update(bytes);
            await consume(bytes);
            this.owner.check();
          },
        },
      },
      { signal: this.owner.signal, deadline: this.owner.deadline, freeSpaceReserveBytes: 0 },
    );
    const result = await Promise.allSettled([job.result, job.settled]);
    if (result.some((r) => r.status === 'rejected' && storeUnavailable(r.reason)))
      throw new MetricReadError('store_unavailable');
    if (result.some((r) => r.status === 'rejected')) return fail();
    this.owner.check();
    if (seen !== endExclusive - start || (hash && hash.hex() !== record.artifact.sha256)) return fail();
  }
  async json(record: OutputFileRecord): Promise<unknown> {
    const length = record.artifact.bytes;
    if (length < 1 || length > 1048576) return fail();
    const data = new Uint8Array(length);
    let offset = 0;
    await this.range(
      record,
      0,
      length,
      async (bytes) => {
        data.set(bytes, offset);
        offset += bytes.byteLength;
      },
      true,
    );
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as unknown;
    } catch {
      return fail();
    }
  }
  /** One record at a time: a plain line, or a gzipped window (decision 093). `bytes` is its stored length. */
  async lines(
    record: OutputFileRecord,
    range: { start: number; end: number },
    maximum: number,
    consume: (value: unknown, bytes: number) => void,
    full = false,
  ): Promise<void> {
    const records = new HistoryRecords(maximum);
    let count = 0;
    let decoded = 0;
    await this.range(
      record,
      range.start,
      range.end,
      async (chunk) => {
        for (let at = 0; at < chunk.length;) {
          const next = cut(records, chunk, at, maximum);
          at += next.used;
          if (!next.record) continue;
          const read = await decodeHistoryRecord(next.record).catch(() => fail());
          decoded += read.decoded;
          if (decoded > HISTORY_DECODED_BYTES) return fail();
          consume(read.value, next.record.bytes);
          if (++count % 64 === 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            this.owner.check();
          }
        }
      },
      full,
    );
    if (records.pending) return fail();
  }
}
function cut(records: HistoryRecords, chunk: Uint8Array, at: number, maximum: number) {
  try {
    return records.take(chunk, at, maximum);
  } catch {
    return fail();
  }
}
