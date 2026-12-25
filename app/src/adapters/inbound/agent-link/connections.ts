/**
 * Decision 078: what the agent listener holds open. A connection is counted from the moment TCP
 * accepts it until its socket is closed. One that has not proved who it is counts against a small
 * total and a smaller share for its source address, and has a short time to do so; an admitted one
 * counts against the agents' own room, which strangers therefore cannot fill.
 */
import type { Server, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { TLSSocket } from 'node:tls';

export interface ConnectionLimits {
  readonly pending: number;
  readonly pendingPerAddress: number;
  readonly admitted: number;
  readonly proofMs: number;
}
export const CONNECTION_LIMITS: ConnectionLimits = Object.freeze({
  /** More than one full share, so that one source cannot take the room of everyone else. */
  pending: 192,
  /**
   * Every agent behind one proxy or connector has one address. An agent dials two at a time and a proof takes
   * milliseconds, so the 95 remote agents an installation can have (decision 083) pass this; the few it closes try
   * again after a random wait. Not higher, since each unproven connection costs about 150 KB.
   */
  pendingPerAddress: 128,
  /** Sixty-four agents and more, each with its parked and its working connections. */
  admitted: 1024,
  proofMs: 10_000,
});
/** How long a closing connection gets to take what was sent to it. */
const LINGER_MS = 5000;

interface Entry {
  readonly address: string;
  readonly socket: Duplex;
  timer: NodeJS.Timeout | undefined;
  admitted: boolean;
  /** Told once, when the peer has proved itself. */
  readonly proven?: (() => void) | undefined;
}
const keyOf = (socket: Socket) => `${socket.remoteAddress}|${socket.remotePort}`;

export class Connections {
  /** In the order they arrived. */
  private readonly pending = new Map<string, Entry>();
  private readonly shares = new Map<string, number>();
  /** The one waiting join connection of each token digest. */
  private readonly joins = new Map<string, TLSSocket>();
  /** Connections that have no address and port of their own: the ones that came through the web address. */
  private readonly named = new WeakMap<Duplex, string>();
  private streams = 0;
  private admitted = 0;
  constructor(private readonly limits: ConnectionLimits = CONNECTION_LIMITS) {}
  /** Listens ahead of TLS: a client that never starts a handshake is counted too. */
  guard(server: Server): void {
    // One more than the two totals, so that a newcomer is still seen and can take the oldest unproven place.
    server.maxConnections = this.limits.pending + this.limits.admitted + 1;
    server.on('connection', (socket: Socket) => this.accept(socket, socket.remoteAddress, keyOf(socket)));
  }
  /** A connection from the web address: the same room and limits, the source as the proxy named it. */
  arrive(socket: TLSSocket, address: string, proven: () => void): void {
    const key = `web|${++this.streams}`;
    this.named.set(socket, key);
    this.accept(socket, address, key, proven);
  }
  private accept(socket: Duplex, address: string | undefined, key: string, proven?: () => void): void {
    if (!address) return void socket.destroy();
    this.makeRoom(address);
    const timer = setTimeout(() => socket.destroy(), this.limits.proofMs);
    const entry: Entry = { address, socket, timer, admitted: false, proven };
    this.pending.set(key, entry);
    this.shares.set(address, (this.shares.get(address) ?? 0) + 1);
    socket.once('close', () => {
      if (entry.admitted) this.admitted -= 1;
      // Still pending: give its share back. Otherwise it made room for a newer one and already did.
      else if (this.pending.get(key) === entry) this.leave(key, entry);
    });
  }
  /**
   * A full share or a full total closes its oldest unproven connection, never the newcomer: behind a proxy
   * every peer has one address, and an agent that proves itself at once must still get in.
   */
  private makeRoom(address: string): void {
    const ofAddress = (this.shares.get(address) ?? 0) >= this.limits.pendingPerAddress;
    if (!ofAddress && this.pending.size < this.limits.pending) return;
    for (const [key, entry] of this.pending) {
      if (ofAddress && entry.address !== address) continue;
      this.leave(key, entry);
      return void entry.socket.destroy();
    }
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
    const key = this.named.get(socket) ?? keyOf(socket);
    const entry = this.pending.get(key);
    if (!entry || this.admitted >= this.limits.admitted) {
      socket.destroy();
      return false;
    }
    this.leave(key, entry);
    entry.admitted = true;
    this.admitted += 1;
    entry.proven?.();
    return true;
  }
  /**
   * Admits a join connection that now waits for setup. A token has one such connection: a newer one closes
   * the older, so one token never fills the agents' room. The returned call ends the waiting.
   */
  admitJoin(socket: TLSSocket, digest: string): (() => void) | null {
    this.joins.get(digest)?.destroy();
    if (!this.admit(socket)) return null;
    this.joins.set(digest, socket);
    const done = () => {
      if (this.joins.get(digest) === socket) this.joins.delete(digest);
    };
    socket.once('close', done);
    return done;
  }
}

/** Every last message: flush it, then close, whether or not the peer ever closes its side. */
export function finish(socket: Duplex, last?: string): void {
  const timer = setTimeout(() => socket.destroy(), LINGER_MS);
  socket.once('close', () => clearTimeout(timer));
  if (last) socket.end(last, () => socket.destroy());
  else socket.end(() => socket.destroy());
}
