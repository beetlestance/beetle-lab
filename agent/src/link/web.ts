/** The web form of the backend's address (decision 102): a WebSocket that carries the link's TLS unchanged. */
import type { Duplex } from 'node:stream';
import { createWebSocketStream, WebSocket } from 'ws';
import { LINK_WEB_MESSAGE_BYTES, splitWrites } from '@beetle/contracts/agent-link';

/** How long the peer's last data has to be read once the WebSocket is closed. */
const LINGER_MS = 5000;

export function webStream(url: string): Duplex {
  const socket = new WebSocket(url, {
    perMessageDeflate: false,
    maxPayload: LINK_WEB_MESSAGE_BYTES,
    followRedirects: false,
    // Not checked, on purpose: the join token's pin on the TLS inside is the only trust anchor.
    rejectUnauthorized: false,
  });
  socket.once('upgrade', (response) => response.socket.setKeepAlive(true, 10_000));
  const stream = splitWrites(createWebSocketStream(socket));
  // For as long as they live: ending a dial raises a second error on a layer whose first was already taken, and an
  // unheard one ends the process. The dial reports the first.
  socket.on('error', () => stream.destroy());
  stream.on('error', () => stream.destroy());
  socket.once('close', () => {
    const timer = setTimeout(() => stream.destroy(), LINGER_MS);
    stream.once('close', () => clearTimeout(timer));
  });
  return stream;
}
