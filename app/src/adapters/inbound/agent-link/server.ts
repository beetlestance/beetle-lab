/**
 * The agent link (decision 078): TLS 1.3 only, off unless configured, on its own port or inside a WebSocket on
 * the web address (decision 102). It authenticates each connection and hands it on; what an agent may learn or
 * become is the caller's `admission`.
 */
import { randomBytes, verify, createPublicKey } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { createSecureContext, createServer, TLSSocket } from 'node:tls';
import type { Server } from 'node:tls';
import {
  LINK_HANDSHAKE_MS,
  LINK_VERSION,
  proofMessage,
  readMessage,
  sendMessage,
  tokenDigest,
} from '@beetle/contracts/agent-link';
import { Connections, finish } from './connections.js';
import type { ConnectionLimits } from './connections.js';

export interface LinkAgent {
  readonly id: string;
  readonly publicKey: string;
  readonly journalAuthority: string;
  readonly revoked: boolean;
}
export interface TunnelFacts {
  readonly credential: string;
  readonly release: string;
  /** Agent clock minus backend clock, and how far that may be off. */
  readonly clock: Readonly<{ offsetMs: number; errorMs: number }>;
}
export interface LinkAdmission {
  agent(id: string): Promise<LinkAgent | null>;
  rotate(id: string, publicKey: string): Promise<boolean>;
  tunnel(agent: LinkAgent, facts: TunnelFacts, socket: TLSSocket): Promise<void>;
  /** What setup needs to configure an agent host. */
  bundle(agentId: string, name?: string): Promise<object>;
  pending(digest: string): Promise<{ id: string; name: string } | null>;
  enrol(input: {
    digest: string;
    publicKey: string;
    journalAuthority: string;
    release: string;
  }): Promise<string | null>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const string = (value: unknown, pattern: RegExp): string => {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('link_message_invalid');
  return value;
};
const releaseOf = (value: unknown) => string(value, /^[\x21-\x7e]{1,64}$/);
const publicKeyOf = (value: unknown) => string(value, /^[A-Za-z0-9_-]{40,128}$/);
function signedBy(publicKey: string, message: Buffer, signature: unknown): boolean {
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'ed25519') return false;
  return verify(null, message, key, Buffer.from(string(signature, /^[A-Za-z0-9_-]{86}$/), 'base64url'));
}
function refuse(socket: TLSSocket, reason: string): void {
  sendMessage(socket, { type: 'refused', reason });
  finish(socket);
}

/** `join`: show the pending agent its catalogue, then spend the token on its key and journal. */
async function join(admission: LinkAdmission, socket: TLSSocket, hello: Record<string, unknown>, held: Connections) {
  const digest = tokenDigest(string(hello.token, /^blja_[A-Za-z0-9_.-]{1,195}$/));
  const release = releaseOf(hello.release);
  const pending = await admission.pending(digest);
  if (!pending) return refuse(socket, 'token');
  // A live token is proof enough to wait for setup to make its key.
  const waited = held.admitJoin(socket, digest);
  if (!waited) return;
  const nonce = randomBytes(32).toString('base64url');
  sendMessage(socket, { type: 'bundle', nonce, ...(await admission.bundle(pending.id, pending.name)) });
  const message = await readMessage(socket, undefined, 60_000);
  // From here the connection is enrolling, not waiting: a newer one leaves it to finish.
  waited();
  if (message.type !== 'enrol') return finish(socket);
  const publicKey = publicKeyOf(message.publicKey);
  if (!signedBy(publicKey, proofMessage(socket, nonce, pending.id), message.signature)) return refuse(socket, 'key');
  const journalAuthority = string(message.journalAuthority, UUID);
  const enrolled = await admission.enrol({ digest, publicKey, journalAuthority, release });
  if (!enrolled) return refuse(socket, 'token');
  sendMessage(socket, { type: 'enrolled', agentId: enrolled });
  finish(socket);
}

interface Challenge {
  readonly agent: LinkAgent;
  readonly proof: Record<string, unknown>;
  readonly sentAt: number;
}
async function challenge(admission: LinkAdmission, socket: TLSSocket, agentId: string): Promise<Challenge | null> {
  const agent = await admission.agent(agentId);
  const nonce = randomBytes(32).toString('base64url');
  const sentAt = Date.now();
  sendMessage(socket, { type: 'challenge', nonce });
  const proof = await readMessage(socket);
  // The same answer for an unknown agent and a bad signature.
  if (
    !agent ||
    proof.type !== 'proof' ||
    !signedBy(agent.publicKey, proofMessage(socket, nonce, agentId), proof.signature)
  ) {
    refuse(socket, 'credential');
    return null;
  }
  if (agent.revoked) {
    refuse(socket, 'revoked');
    return null;
  }
  return { agent, proof, sentAt };
}
function tunnelFacts({ agent, proof, sentAt }: Challenge, release: string): TunnelFacts | null {
  if (proof.journalAuthority !== agent.journalAuthority) return null;
  const received = Date.now();
  const now = proof.now;
  if (typeof now !== 'number' || !Number.isSafeInteger(now)) return null;
  const credential = string(proof.credential, /^[A-Za-z0-9_-]{43,128}$/);
  const offsetMs = Math.round(now - (sentAt + received) / 2);
  return { credential, release, clock: { offsetMs, errorMs: Math.ceil((received - sentAt) / 2) } };
}
async function authenticated(
  admission: LinkAdmission,
  socket: TLSSocket,
  hello: Record<string, unknown>,
  held: Connections,
) {
  const release = releaseOf(hello.release);
  const answered = await challenge(admission, socket, string(hello.agentId, UUID));
  if (!answered || !held.admit(socket)) return;
  const { agent, proof } = answered;
  if (proof.nextPublicKey !== undefined && !(await admission.rotate(agent.id, publicKeyOf(proof.nextPublicKey))))
    return refuse(socket, 'credential');
  if (hello.purpose === 'bundle') {
    sendMessage(socket, { type: 'bundle', ...(await admission.bundle(agent.id)) });
    return finish(socket);
  }
  const facts = tunnelFacts(answered, release);
  if (!facts) return refuse(socket, 'journal');
  sendMessage(socket, { type: 'ready' });
  socket.setTimeout(0);
  await admission.tunnel(agent, facts, socket);
}
async function serve(admission: LinkAdmission, socket: TLSSocket, held: Connections): Promise<void> {
  const hello = await readMessage(socket);
  if (hello.v !== LINK_VERSION) return refuse(socket, 'version');
  if (hello.type === 'join') return join(admission, socket, hello, held);
  if (hello.type === 'hello') return authenticated(admission, socket, hello, held);
  socket.destroy();
}

export interface LinkServer {
  /** The agent port; the caller decides whether it listens. */
  readonly server: Server;
  /**
   * Takes a byte stream that arrived another way; `address` is the source its limits count against, and `proven`
   * is told when the peer has proved itself. The returned socket closes when the connection is dropped.
   */
  accept(stream: Duplex, address: string, proven: () => void): TLSSocket;
}
export function createLinkServer(
  tls: { key: string; cert: string },
  admission: LinkAdmission,
  limits?: ConnectionLimits,
): LinkServer {
  const held = new Connections(limits);
  const connected = (socket: TLSSocket) => {
    socket.setTimeout(75_000, () => socket.destroy());
    // Refusals are sent above; anything else is a broken or hostile peer.
    void serve(admission, socket, held).catch(() => socket.destroy());
  };
  const server = createServer({ ...tls, minVersion: 'TLSv1.3', handshakeTimeout: LINK_HANDSHAKE_MS }, (socket) => {
    socket.on('error', () => socket.destroy());
    connected(socket);
  });
  held.guard(server);
  server.on('tlsClientError', (_error, socket) => socket.destroy());
  const secureContext = createSecureContext({ ...tls, minVersion: 'TLSv1.3' });
  const accept = (stream: Duplex, address: string, proven: () => void) => {
    const socket = new TLSSocket(stream, { isServer: true, secureContext });
    const timer = setTimeout(() => socket.destroy(), LINK_HANDSHAKE_MS);
    socket.on('error', () => socket.destroy());
    stream.on('error', () => socket.destroy());
    // Closing either layer closes both.
    stream.once('close', () => socket.destroy());
    socket.once('close', () => {
      clearTimeout(timer);
      stream.destroy();
    });
    socket.once('secure', () => {
      clearTimeout(timer);
      connected(socket);
    });
    held.arrive(socket, address, proven);
    return socket;
  };
  return { server, accept };
}
