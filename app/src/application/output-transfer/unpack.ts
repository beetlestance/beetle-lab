import { sourceBundleHeader } from '@beetle/contracts/output-source';
import type { SourceBundleEntry } from '@beetle/contracts/output-source';
import { requireTransfer as check, fail } from './errors.js';

/** Takes exact lengths from the untrusted stream; holds at most one requested block. */
export class BundleReader {
  private readonly source: AsyncIterator<Uint8Array>;
  private rest: Uint8Array = new Uint8Array(0);
  private ended = false;
  constructor(stream: AsyncIterable<Uint8Array>) {
    this.source = stream[Symbol.asyncIterator]();
  }
  private async fill(): Promise<boolean> {
    while (!this.rest.byteLength && !this.ended) {
      let next: IteratorResult<Uint8Array>;
      try {
        next = await this.source.next();
      } catch {
        fail('integrity');
      }
      if (next.done) this.ended = true;
      else this.rest = next.value;
    }
    return this.rest.byteLength > 0;
  }
  /** `length` bytes, or fewer only when the stream ends first. */
  async take(length: number): Promise<Uint8Array> {
    const out = new Uint8Array(length);
    let size = 0;
    while (size < length && (await this.fill())) {
      const part = this.rest.subarray(0, length - size);
      out.set(part, size);
      size += part.byteLength;
      this.rest = this.rest.subarray(part.byteLength);
    }
    return out.subarray(0, size);
  }
  /**
   * The next entry must be exactly the requested one: nothing is read from the header, so it can
   * name no other artifact, length or path. False when the stream ends inside it.
   */
  async header(entry: SourceBundleEntry): Promise<boolean> {
    const expected = new TextEncoder().encode(sourceBundleHeader(entry));
    const actual = await this.take(expected.byteLength);
    check(actual.every((byte, index) => byte === expected[index]));
    return actual.byteLength === expected.byteLength;
  }
  /** Nothing may follow the last requested entry. */
  async finished(): Promise<void> {
    check(!(await this.fill()));
  }
}
