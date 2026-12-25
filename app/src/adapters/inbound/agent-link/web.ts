/**
 * The agent link on the backend's web address (decision 102): a WebSocket upgrade of `/agent`, whose bytes are
 * the same TLS link as on the agent port. Nothing here authenticates: the link inside does, end to end.
 */
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { createWebSocketStream, WebSocketServer } from 'ws';
import { LINK_WEB_MESSAGE_BYTES, LINK_WEB_PATH } from '@beetle/contracts/agent-link';
import { finish } from './connections.js';

/** How long the peer's last data has to be read once the WebSocket is closed. */
const LINGER_MS = 5000;

export interface WebLink {
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Drops every connection and refuses new ones; the HTTP server cannot close while they are open. */
  close(): void;
}
/** Every upgrade the link does not take gets this, and is closed. */
export function refuseUpgrade(socket: Duplex): void {
  socket.on('error', () => socket.destroy());
  finish(socket, 'HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
}
/** As for the API: behind the bundled proxy the peer is the proxy, which names its own peer. */
function source(request: IncomingMessage, behindProxy: boolean): string {
  const named = behindProxy ? request.headers['x-beetle-client'] : undefined;
  return typeof named === 'string' && isIP(named) !== 0 ? named : (request.socket.remoteAddress ?? '');
}
export function createWebLink(accept: (stream: Duplex, address: string) => void, behindProxy: boolean): WebLink {
  const server = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: LINK_WEB_MESSAGE_BYTES });
  let closed = false;
  return {
    upgrade(request, socket, head) {
      // A browser names an Origin; an agent never does.
      if (closed || request.url !== LINK_WEB_PATH || request.headers.origin !== undefined) return refuseUpgrade(socket);
      socket.on('error', () => socket.destroy());
      const address = source(request, behindProxy);
      // Anything but a WebSocket handshake is answered and closed here.
      server.handleUpgrade(request, socket as Socket, head, (webSocket) => {
        const tcp = socket as Socket;
        // The API's request timeout does not apply to a parked connection.
        tcp.setTimeout(0);
        tcp.setKeepAlive(true, 10_000);
        const stream = createWebSocketStream(webSocket);
        stream.on('error', () => stream.destroy());
        webSocket.once('close', () => {
          const timer = setTimeout(() => stream.destroy(), LINGER_MS);
          stream.once('close', () => clearTimeout(timer));
        });
        accept(stream, address);
      });
    },
    close() {
      closed = true;
      for (const webSocket of server.clients) webSocket.terminate();
    },
  };
}
