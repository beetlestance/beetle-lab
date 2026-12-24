import { MAILBOX_BYTES, MAILBOX_HEADER_BYTES } from '@beetle/contracts/live-mailbox';
import type { MailboxFile } from '../wrapper/live-mailbox/index.js';

/**
 * A mailbox with no file behind it: the wrapper's sink still writes its fixed envelope into memory,
 * and each committed frame (head, then payload) goes to `emit`. Replaces the tmpfs mailbox the agent
 * once read through Docker's archive endpoint (decision 013, amended).
 */
export function streamMailbox(emit: (frame: Uint8Array) => void, ended: () => void): MailboxFile {
  const image = Buffer.alloc(MAILBOX_BYTES);
  let closed = false;
  return {
    size: () => Promise.resolve(MAILBOX_BYTES),
    write(bytes, position) {
      if (closed || position < 0 || position + bytes.length > MAILBOX_BYTES)
        return Promise.reject(new Error('mailbox'));
      image.set(bytes, position);
      // The sink's last write is the committed head at offset 0.
      if (position === 0 && bytes.length === MAILBOX_HEADER_BYTES && image[8] === 1) {
        const length = image.readUInt32BE(20);
        if (length >= 1 && length <= MAILBOX_BYTES - 2 * MAILBOX_HEADER_BYTES)
          emit(Buffer.from(image.subarray(0, MAILBOX_HEADER_BYTES + length)));
      }
      return Promise.resolve(bytes.length);
    },
    close() {
      closed = true;
      return Promise.resolve();
    },
    loadEnded() {
      if (!closed) ended();
    },
  };
}
