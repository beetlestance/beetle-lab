/**
 * The records of a stored chart history (decision 093). A record is a plain JSON line, or since data version 2 a
 * window gzipped on its own: `<length of the gzip member>\n<member>\n`. Every other line is the same in both versions,
 * so a reader of version 1 reads the header of version 2, and refuses it.
 */
export const HISTORY_DATA_VERSION = 2;
/** The most one record weighs, stored or decoded. */
export const HISTORY_WINDOW_BYTES = 1_048_576;
/** The most one archive file decodes to. The engine ends the history here, and no reader goes past it. */
export const HISTORY_DECODED_BYTES = 268_435_456;

const NEWLINE = 10;
const rejected = () => new Error('Invalid history record');

export interface HistoryRecord {
  /** The line with its newline, or the gzip member. A view that lasts until the next `take`. */
  readonly data: Uint8Array;
  readonly gzip: boolean;
  /** What the record takes in the file: the length the index counts. */
  readonly bytes: number;
}

export function historyRecordFrame(member: Uint8Array): Uint8Array {
  const length = new TextEncoder().encode(`${member.byteLength}\n`);
  const frame = new Uint8Array(length.byteLength + member.byteLength + 1);
  frame.set(length);
  frame.set(member, length.byteLength);
  frame[frame.byteLength - 1] = NEWLINE;
  return frame;
}

/** Cuts stored bytes into records, one at a time, whatever pieces they arrive in. */
export class HistoryRecords {
  private readonly buffer: Uint8Array;
  private used = 0;
  private lengthLine = 0;
  private memberEnd = 0;
  constructor(capacity: number) {
    this.buffer = new Uint8Array(capacity);
  }
  get pending(): boolean {
    return this.used > 0;
  }
  /** Takes from `chunk`, from `from` on, until one record is whole or the chunk ends. */
  take(chunk: Uint8Array, from: number, maximum: number): { used: number; record?: HistoryRecord } {
    let at = from;
    while (at < chunk.length) {
      if (this.memberEnd) {
        at += this.copy(chunk.subarray(at, at + this.memberEnd - this.used), maximum);
        if (this.used === this.memberEnd) return { used: at - from, record: this.member() };
        continue;
      }
      const newline = chunk.indexOf(NEWLINE, at);
      at += this.copy(chunk.subarray(at, newline < 0 ? chunk.length : newline + 1), maximum);
      if (newline < 0) break;
      const record = this.line(maximum);
      if (record) return { used: at - from, record };
    }
    return { used: at - from };
  }
  private copy(piece: Uint8Array, maximum: number): number {
    if (this.used + piece.length > Math.min(maximum, this.buffer.length)) throw rejected();
    this.buffer.set(piece, this.used);
    this.used += piece.length;
    return piece.length;
  }
  /** A line that starts with a digit is the length of the gzip member after it. */
  private line(maximum: number): HistoryRecord | undefined {
    const first = this.buffer[0]!;
    if (first < 48 || first > 57) {
      const record = { data: this.buffer.subarray(0, this.used), gzip: false, bytes: this.used };
      this.used = 0;
      return record;
    }
    const text = new TextDecoder().decode(this.buffer.subarray(0, this.used));
    if (!/^[1-9][0-9]{0,6}\n$/.test(text)) throw rejected();
    this.lengthLine = this.used;
    this.memberEnd = this.used + Number(text) + 1;
    if (this.memberEnd > Math.min(maximum, this.buffer.length)) throw rejected();
    return undefined;
  }
  private member(): HistoryRecord {
    if (this.buffer[this.used - 1] !== NEWLINE) throw rejected();
    const record = { data: this.buffer.subarray(this.lengthLine, this.used - 1), gzip: true, bytes: this.used };
    this.used = 0;
    this.memberEnd = 0;
    return record;
  }
}

/** Stops as soon as the output passes the limit, so a small member cannot fill memory. */
async function inflate(member: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter();
  // A damaged member fails the read below; these two would only report it again.
  void writer.write(member.slice()).catch(() => undefined);
  void writer.close().catch(() => undefined);
  const reader = stream.readable.getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > HISTORY_WINDOW_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw rejected();
    }
    pieces.push(next.value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.byteLength;
  }
  return whole;
}

/** The record's JSON and how many bytes it decoded to. */
export async function decodeHistoryRecord(record: HistoryRecord): Promise<{ value: unknown; decoded: number }> {
  const bytes = record.gzip ? await inflate(record.data) : record.data;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return { value: JSON.parse(text) as unknown, decoded: bytes.byteLength };
}
