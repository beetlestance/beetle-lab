/**
 * Decision 102: a WebSocket stream sends each write as one message and the peer refuses one over its bound, while
 * TLS may hand down any amount at once. So a large write goes out in parts, each after the one before is taken.
 */
import type { Duplex } from 'node:stream';

export const LINK_WEB_PART_BYTES = 65_536;

export function splitWrites(stream: Duplex): Duplex {
  const write = stream._write.bind(stream);
  stream._write = (chunk: Buffer, encoding, callback) => {
    let at = 0;
    const next = (error?: Error | null) => {
      if (error || at >= chunk.length) return callback(error);
      const part = chunk.subarray(at, at + LINK_WEB_PART_BYTES);
      at += part.length;
      write(part, encoding, next);
    };
    if (chunk.length <= LINK_WEB_PART_BYTES) return write(chunk, encoding, callback);
    next();
  };
  return stream;
}
