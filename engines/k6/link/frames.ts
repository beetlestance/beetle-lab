import type { Readable } from 'node:stream';

/** One frame: a type byte, a 32-bit big-endian length, then the payload. Both pipes use it. */
export const MAX_FRAME_BYTES = 1_048_576;
export interface Frame {
  readonly type: string;
  readonly payload: Buffer;
}
export function encodeFrame(type: string, payload: Uint8Array | string = ''): Buffer {
  const body = typeof payload === 'string' ? Buffer.from(payload) : Buffer.from(payload);
  if (type.length !== 1 || body.length > MAX_FRAME_BYTES) throw new Error('frame');
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
}
/** Frames from a pipe. A torn or oversized frame throws, so a broken peer is never half-read. */
export async function* readFrames(stream: Readable): AsyncGenerator<Frame> {
  let pending: Buffer = Buffer.alloc(0);
  for await (const chunk of stream) {
    pending = pending.length === 0 ? (chunk as Buffer) : Buffer.concat([pending, chunk as Buffer]);
    for (;;) {
      if (pending.length < 5) break;
      const length = pending.readUInt32BE(1);
      if (length > MAX_FRAME_BYTES) throw new Error('frame');
      if (pending.length < 5 + length) break;
      yield { type: pending.toString('latin1', 0, 1), payload: Buffer.from(pending.subarray(5, 5 + length)) };
      pending = pending.subarray(5 + length);
    }
  }
  if (pending.length > 0) throw new Error('frame');
}
