/**
 * The remote agent's side of decision 078: keep a few authenticated connections parked at the backend and,
 * when one carries a request, splice it to this agent's own loopback listener.
 */
import { createPublicKey, createPrivateKey } from 'node:crypto';
import { connect as connectLocal } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { PARKED_AGENT_MS } from '@beetle/contracts/agent-link';
import { dial, hello, LinkRefused, reply } from './connect.js';
import { newKeys, readLinkState, writeLinkState } from './state.js';
import type { LinkState } from './state.js';

export { AGENT_RELEASE, dial, hello, LinkRefused, reply, signature } from './connect.js';
export { newKeys, readLinkState, writeLinkState } from './state.js';
export type { AgentKeys, LinkState } from './state.js';

const PARKED = 4;
/**
 * Dials under way at once. Every agent behind one proxy shares the backend's limit on unproven connections, so a
 * whole installation cut off together must stay under it.
 */
const DIALS = 2;
const ROTATE_MS = 30 * 86_400_000;
const BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000];

export interface AgentLinkOptions {
  readonly statePath: string;
  readonly credential: string;
  readonly port: number;
  readonly log: (line: string) => void;
}
const publicOf = (privateKey: string): string => {
  const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64url'), type: 'pkcs8', format: 'der' });
  return (createPublicKey(key).export({ type: 'spki', format: 'der' }) as Buffer).toString('base64url');
};

class AgentLink {
  private readonly sockets = new Set<TLSSocket>();
  private readonly stop = new AbortController();
  private opening = 0;
  private parked = 0;
  private failures = 0;
  private retry: NodeJS.Timeout | undefined;
  private closed = false;
  private connected = false;
  constructor(
    private readonly options: AgentLinkOptions,
    private state: LinkState,
  ) {}
  /**
   * Keeps the parked count at target, one attempt at a time while the backend is unreachable. A parked connection
   * means it is reachable, so a failed dial then only delays the next one.
   */
  fill(): void {
    if (this.closed || this.retry) return;
    const unreachable = this.failures > 0 && this.parked === 0;
    const target = unreachable || this.rotationDue() ? 1 : PARKED;
    while (this.parked + this.opening < target && this.opening < DIALS) void this.open();
  }
  private rotationDue(): boolean {
    return this.state.nextPrivateKey !== undefined || Date.now() - this.state.rotatedAtMs > ROTATE_MS;
  }
  private async open(): Promise<void> {
    this.opening++;
    try {
      const socket = await this.authenticate();
      this.park(socket);
      if (!this.connected) this.options.log('Connected to the backend.');
      this.connected = true;
      this.failures = 0;
    } catch (error) {
      this.failed(error);
    } finally {
      this.opening--;
      this.fill();
    }
  }
  private async authenticate(): Promise<TLSSocket> {
    if (this.rotationDue() && !this.state.nextPrivateKey)
      await this.save({ ...this.state, nextPrivateKey: newKeys().privateKey });
    const next = this.state.nextPrivateKey;
    try {
      const socket = await this.present(this.state.privateKey, next);
      if (next) await this.promote(next);
      return socket;
    } catch (error) {
      if (!next || !(error instanceof LinkRefused) || error.reason !== 'credential') throw error;
      // The backend stored the new key but its answer was lost.
      const socket = await this.present(next, undefined);
      await this.promote(next);
      return socket;
    }
  }
  private async present(privateKey: string, next: string | undefined): Promise<TLSSocket> {
    const socket = await dial({ address: this.state.backend, pin: this.state.pin }, this.stop.signal);
    this.sockets.add(socket);
    socket.once('close', () => this.sockets.delete(socket));
    // A dial that ends after `close` must not stay open.
    if (this.closed) socket.destroy();
    try {
      const facts = {
        credential: this.options.credential,
        journalAuthority: this.state.journalAuthority,
        ...(next ? { nextPublicKey: publicOf(next) } : {}),
      };
      await hello(socket, { agentId: this.state.agentId, privateKey, purpose: 'tunnel', facts });
      await reply(socket, 'ready');
      return socket;
    } catch (error) {
      socket.destroy();
      throw error;
    }
  }
  private async promote(privateKey: string): Promise<void> {
    const { version, backend, pin, agentId, journalAuthority } = this.state;
    await this.save({ version, backend, pin, agentId, journalAuthority, privateKey, rotatedAtMs: Date.now() });
  }
  private async save(state: LinkState): Promise<void> {
    await writeLinkState(this.options.statePath, state);
    this.state = state;
  }
  private park(socket: TLSSocket): void {
    this.parked++;
    socket.setKeepAlive(true, 10_000);
    socket.setTimeout(PARKED_AGENT_MS, () => socket.destroy());
    let idle = true;
    const leave = () => {
      if (!idle) return;
      idle = false;
      this.parked--;
      this.fill();
    };
    socket.once('close', leave);
    socket.once('data', (first: Buffer) => {
      socket.pause();
      socket.unshift(first);
      socket.setTimeout(0);
      this.splice(socket);
      leave();
    });
    socket.resume();
  }
  private splice(socket: TLSSocket): void {
    const local = connectLocal(this.options.port, '127.0.0.1');
    local.on('error', () => local.destroy());
    local.once('close', () => socket.destroy());
    socket.once('close', () => local.destroy());
    socket.pipe(local);
    local.pipe(socket);
  }
  private failed(error: unknown): void {
    if (this.closed) return;
    const refused = error instanceof LinkRefused ? error.reason : null;
    if (refused === 'revoked') {
      this.options.log('This agent was revoked. It will take no more work; set up a new agent to use this host.');
      return this.close();
    }
    if (this.failures === 0) {
      const unreachable = `Cannot reach the backend (${(error as Error).message}).`;
      this.options.log(refused ? `The backend refused this agent (${refused}).` : unreachable);
    }
    this.connected = false;
    // Half to all of the step, so that agents cut off together do not come back together.
    const wait = BACKOFF_MS[Math.min(this.failures, BACKOFF_MS.length - 1)]! * (0.5 + Math.random() / 2);
    this.failures++;
    this.retry ??= setTimeout(() => {
      this.retry = undefined;
      this.fill();
    }, wait);
  }
  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    this.stop.abort();
    for (const socket of this.sockets) socket.destroy();
  }
}

/** Null when this host was never enrolled. */
export async function startAgentLink(options: AgentLinkOptions): Promise<{ close(): void } | null> {
  const state = await readLinkState(options.statePath);
  if (!state) return null;
  const link = new AgentLink(options, state);
  link.fill();
  return link;
}
