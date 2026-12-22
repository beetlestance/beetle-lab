/**
 * Decision 078: what the agent listener holds open. A connection is counted from the moment TCP
 * accepts it until its socket is closed. One that has not proved who it is counts against a small
 * total and a smaller share for its source address, and has a short time to do so; an admitted one
 * counts against the agents' own room, which strangers therefore cannot fill.
 */
import type { Server, Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';

export interface ConnectionLimits {
  readonly pending: number;
  readonly pendingPerAddress: number;
  readonly admitted: number;
  readonly proofMs: number;
}
export const CONNECTION_LIMITS: ConnectionLimits = Object.freeze({
  pending: 128,
  pendingPerAddress: 16,
  /** Sixty-four agents, each with its parked and its working connections. */
  admitted: 1024,
  proofMs: 10_000,
});
/** How long a closing connection gets to take what was sent to it. */
const LINGER_MS = 5000;

interface Entry {
  readonly address: string;
  timer: NodeJS.Timeout | undefined;
}
const keyOf = (socket: Socket) => `${socket.remoteAddress}|${socket.remotePort}`;

export class Connections {
  private readonly pending = new Map<string, Entry>();
  private readonly shares = new Map<string, number>();
  private admitted = 0;
  constructor(private readonly limits: ConnectionLimits = CONNECTION_LIMITS) {}
  /** Listens ahead of TLS: a client that never starts a handshake is counted too. */
  guard(server: Server): void {
    server.maxConnections = this.limits.pending + this.limits.admitted;
    server.on('connection', (socket) => this.accept(socket));
  }
  private accept(socket: Socket): void {
    const address = socket.remoteAddress;
    const share = address ? (this.shares.get(address) ?? 0) : 0;
    if (!address || this.pending.size >= this.limits.pending || share >= this.limits.pendingPerAddress)
      return void socket.destroy();
    const key = keyOf(socket);
    const entry: Entry = { address, timer: setTimeout(() => socket.destroy(), this.limits.proofMs) };
    this.pending.set(key, entry);
    this.shares.set(address, share + 1);
    socket.once('close', () => {
      // Still pending: give its share back. Otherwise it was admitted.
      if (this.pending.get(key) === entry) this.leave(key, entry);
      else this.admitted -= 1;
    });
  }
  private leave(key: string, entry: Entry): void {
    clearTimeout(entry.timer);
    this.pending.delete(key);
    const share = this.shares.get(entry.address)! - 1;
    if (share === 0) this.shares.delete(entry.address);
    else this.shares.set(entry.address, share);
  }
  /** The peer proved itself. False, and the socket is destroyed, when the agents' room is full. */
  admit(socket: TLSSocket): boolean {
    const key = keyOf(socket);
    const entry = this.pending.get(key);
    if (!entry || this.admitted >= this.limits.admitted) {
      socket.destroy();
      return false;
    }
    this.leave(key, entry);
    this.admitted += 1;
    return true;
  }
}

/** Every last message: flush it, then close, whether or not the peer ever closes its side. */
export function finish(socket: TLSSocket): void {
  const timer = setTimeout(() => socket.destroy(), LINGER_MS);
  socket.once('close', () => clearTimeout(timer));
  socket.end(() => socket.destroy());
}
