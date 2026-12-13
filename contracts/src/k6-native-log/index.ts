/**
 * Raw k6 stderr kept for a bounded time (decision 046). Unlike `k6-diagnostics`, the
 * bytes are native and may carry URLs or response text; reads are therefore gated by
 * age, and the file is never parsed, rendered as a label or copied into other artefacts.
 */
export const K6_NATIVE_LOG_KIND = 'k6-native-log';
export const K6_NATIVE_LOG_FILE = 'k6-native-log.txt';
/** File ceiling, truncation marker included. Native stderr above 64 KiB already fails the process. */
export const K6_NATIVE_LOG_BYTES = 65_536;
/** Room kept for the marker when the retained prefix is shortened. */
export const K6_NATIVE_LOG_MARKER_BYTES = 256;
export const K6_NATIVE_LOG_DEFAULT_DAYS = 90;
export const K6_NATIVE_LOG_MAXIMUM_DAYS = 365_000;
const DAY_MS = 86_400_000;

export function nativeLogMarker(kind: 'truncated' | 'interrupted', retained: number, observed: number): string {
  return kind === 'truncated'
    ? `\n[beetle-lab: raw k6 log truncated; kept the first ${retained} of ${observed} bytes]\n`
    : `\n[beetle-lab: raw k6 log capture ended early; kept ${retained} of ${observed} bytes]\n`;
}

/** Bounded tee of native stderr. Holds at most one 64 KiB buffer; never decodes the bytes. */
export class NativeLogCapture {
  private readonly buffer = new Uint8Array(K6_NATIVE_LOG_BYTES);
  private retained = 0;
  private observed = 0;
  private ended = false;
  push(bytes: Uint8Array): void {
    this.observed += bytes.length;
    const room = K6_NATIVE_LOG_BYTES - this.retained;
    if (room <= 0) return;
    const taken = bytes.subarray(0, room);
    this.buffer.set(taken, this.retained);
    this.retained += taken.length;
  }
  /** Real EOF of the stream; without it the snapshot carries the early-end marker. */
  end(): void {
    this.ended = true;
  }
  get observedBytes(): number {
    return this.observed;
  }
  /** Null when nothing was observed. Otherwise the whole log, or a shortened prefix plus one marker. */
  snapshot(): Uint8Array | null {
    if (this.observed === 0) return null;
    const truncated = this.observed > K6_NATIVE_LOG_BYTES;
    if (this.ended && !truncated) return this.buffer.slice(0, this.retained);
    const prefix = utf8Prefix(this.buffer, Math.min(this.retained, K6_NATIVE_LOG_BYTES - K6_NATIVE_LOG_MARKER_BYTES));
    const marker = new TextEncoder().encode(
      nativeLogMarker(truncated ? 'truncated' : 'interrupted', prefix.length, this.observed),
    );
    const output = new Uint8Array(prefix.length + marker.length);
    output.set(prefix, 0);
    output.set(marker, prefix.length);
    return output;
  }
}

/** Never split a multi-byte UTF-8 sequence at the cut; invalid native bytes stay as they are. */
function utf8Prefix(bytes: Uint8Array, length: number): Uint8Array {
  let end = length;
  if (end < bytes.length) while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end);
}

/** `BEETLE_K6_RAW_LOG_DAYS`: absent means 90; 0 turns reads off; otherwise 1 to 365000 days. */
export function captureNativeLogDays(value: string | undefined): number {
  if (value === undefined) return K6_NATIVE_LOG_DEFAULT_DAYS;
  if (!/^(0|[1-9][0-9]{0,5})$/.test(value)) throw new RangeError('Invalid raw k6 log retention');
  const days = Number(value);
  if (days > K6_NATIVE_LOG_MAXIMUM_DAYS) throw new RangeError('Invalid raw k6 log retention');
  return days;
}

export interface NativeLogAge {
  readonly requestedAt: string;
  readonly pinned: boolean;
  readonly days: number;
  readonly now: number;
}
/** First instant an unpinned log is no longer served; null when reads are off or the time is unreadable. */
export function nativeLogExpiresAt(input: Omit<NativeLogAge, 'now' | 'pinned'>): number | null {
  const requested = Date.parse(input.requestedAt);
  if (input.days === 0 || !Number.isFinite(requested)) return null;
  return requested + input.days * DAY_MS;
}
/** Readable while pinned, or strictly before `requestedAt + days`. Off (0) or an unreadable time is never readable. */
export function nativeLogReadable(input: NativeLogAge): boolean {
  if (!Number.isSafeInteger(input.days) || input.days < 0 || input.days > K6_NATIVE_LOG_MAXIMUM_DAYS) return false;
  const expires = nativeLogExpiresAt(input);
  if (expires === null) return false;
  return input.pinned || input.now < expires;
}
