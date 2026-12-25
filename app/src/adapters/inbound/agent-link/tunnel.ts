/**
 * One remote agent's connections (decision 078). The unchanged runner gateway speaks HTTP to a loopback port;
 * each connection it opens there is spliced onto a parked TLS connection the agent dialled.
 */
import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { PARKED_BACKEND_MS } from '@beetle/contracts/agent-link';

const PARKED_LIMIT = 8;
const WAITING_LIMIT = 16;
/** How long a request waits for the agent to park its next connection. */
const WAIT_MS = 2000;
/** Ages a parked connection out up to this much early, so that those parked together do not all go at once. */
const PARKED_SPREAD_MS = 15_000;

export class AgentTunnel {
  private readonly parked: { socket: Socket; timer: NodeJS.Timeout; ended: () => void }[] = [];
  private readonly waiting: { socket: Socket; timer: NodeJS.Timeout }[] = [];
  private readonly all = new Set<Socket>();
  private readonly server: Server;
  private parkedAt = Number.NEGATIVE_INFINITY;
  private closed = false;
  private constructor() {
    this.server = createServer((socket) => this.request(socket));
  }
  static async open(): Promise<AgentTunnel> {
    const tunnel = new AgentTunnel();
    await new Promise<void>((resolve, reject) => {
      tunnel.server.once('error', reject);
      tunnel.server.listen(0, '127.0.0.1', resolve);
    });
    return tunnel;
  }
  origin(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  /** Whether the agent holds a connection open, or did a moment ago. */
  online(): boolean {
    return this.parked.length > 0 || performance.now() - this.parkedAt < WAIT_MS;
  }
  private track(socket: Socket): void {
    this.all.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => this.all.delete(socket));
  }
  private splice(request: Socket, agent: Socket): void {
    request.pipe(agent);
    agent.pipe(request);
    request.once('close', () => agent.destroy());
    agent.once('close', () => request.destroy());
  }
  private request(socket: Socket): void {
    this.track(socket);
    // Newest first: an older connection is likelier to have silently died.
    const free = this.parked.pop();
    if (free) {
      clearTimeout(free.timer);
      free.socket.off('end', free.ended);
      return this.splice(socket, free.socket);
    }
    if (this.closed || !this.online() || this.waiting.length >= WAITING_LIMIT) return void socket.destroy();
    const entry = { socket, timer: setTimeout(() => socket.destroy(), WAIT_MS) };
    this.waiting.push(entry);
    socket.once('close', () => {
      clearTimeout(entry.timer);
      const at = this.waiting.indexOf(entry);
      if (at !== -1) this.waiting.splice(at, 1);
    });
  }
  /** An authenticated connection from the agent, waiting for work. */
  park(socket: Socket): void {
    if (this.closed) return void socket.destroy();
    this.parkedAt = performance.now();
    this.track(socket);
    socket.setKeepAlive(true, 10_000);
    const next = this.waiting.shift();
    if (next) {
      clearTimeout(next.timer);
      return this.splice(next.socket, socket);
    }
    const entry = {
      socket,
      timer: setTimeout(
        () => {
          // Aged out, not lost: the agent stays online while its next one arrives.
          this.parkedAt = performance.now();
          socket.destroy();
        },
        PARKED_BACKEND_MS - PARKED_SPREAD_MS * Math.random(),
      ),
      ended: () => void socket.destroy(),
    };
    this.parked.push(entry);
    socket.once('close', () => {
      clearTimeout(entry.timer);
      const at = this.parked.indexOf(entry);
      if (at !== -1) this.parked.splice(at, 1);
    });
    // Read so that a close is seen; the agent never speaks before a request reaches it.
    socket.once('end', entry.ended);
    socket.resume();
    while (this.parked.length > PARKED_LIMIT) this.parked[0]!.socket.destroy();
  }
  /** Drops every connection at once; the loopback port stays for later ones. */
  disconnect(): void {
    this.parkedAt = Number.NEGATIVE_INFINITY;
    for (const socket of this.all) socket.destroy();
  }
  async close(): Promise<void> {
    this.closed = true;
    this.disconnect();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
