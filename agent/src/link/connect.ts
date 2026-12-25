/** One connection to the backend's agent link (decisions 078 and 102): pinned TLS 1.3, then a signed hello. */
import { createPrivateKey, sign, X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import type { Duplex } from 'node:stream';
import { connect } from 'node:tls';
import type { TLSSocket } from 'node:tls';
import {
  LINK_BUNDLE_BYTES,
  LINK_HANDSHAKE_MS,
  LINK_VERSION,
  linkAddress,
  proofMessage,
  publicKeyPin,
  readMessage,
  samePin,
  sendMessage,
} from '@beetle/contracts/agent-link';
import type { AgentProof } from '@beetle/contracts/agent-link';
import packageJson from '../../package.json' with { type: 'json' };
import { webStream } from './web.js';

export const AGENT_RELEASE: string = packageJson.version;

export class LinkRefused extends Error {
  constructor(readonly reason: string) {
    super('The backend refused this agent');
  }
}
export interface Backend {
  /** `host:port` or `https://host[:port]/agent`, as the operator gave it. */
  readonly address: string;
  readonly pin: string;
}
/** Where TLS runs: over TCP to the agent listener, or inside a WebSocket on the web address. */
function transport(address: string): { host: string; port: number; servername?: string } | { socket: Duplex } {
  const target = linkAddress(address);
  if (!target) throw new Error('Invalid backend address');
  if (target.kind === 'web') return { socket: webStream(target.url) };
  const { host, port } = target;
  return { host, port, ...(isIP(host) ? {} : { servername: host }) };
}
/**
 * Resolves only once the peer proved it holds the pinned key; nothing is sent before that. `signal` ends a dial
 * that is still under way; the caller owns the socket once it has it.
 */
export function dial(backend: Backend, signal?: AbortSignal): Promise<TLSSocket> {
  if (signal?.aborted) return Promise.reject(new Error('link_closed'));
  const carrier = transport(backend.address);
  const web = 'socket' in carrier ? carrier.socket : undefined;
  return new Promise((resolve, reject) => {
    const socket = connect({
      ...carrier,
      minVersion: 'TLSv1.3',
      // The join token's pin is the trust anchor, not a certificate authority or a name.
      rejectUnauthorized: false,
    });
    // For as long as it lives; the first error also rejects the dial.
    socket.on('error', () => socket.destroy());
    // Closing either layer closes both.
    web?.on('error', (error) => socket.destroy(error));
    web?.once('close', () => socket.destroy());
    if (web) socket.once('close', () => web.destroy());
    // The web form opens a WebSocket first, so it has twice as long.
    const limit = web ? 2 * LINK_HANDSHAKE_MS : LINK_HANDSHAKE_MS;
    const timer = setTimeout(() => socket.destroy(new Error('link_timeout')), limit);
    const abort = () => socket.destroy(new Error('link_closed'));
    signal?.addEventListener('abort', abort);
    const settled = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      socket.off('error', failed).off('close', closed);
    };
    const failed = (error: Error) => {
      settled();
      socket.destroy();
      reject(error);
    };
    const closed = () => failed(new Error('link_closed'));
    socket.once('error', failed).once('close', closed);
    socket.once('secureConnect', () => {
      const der = socket.getPeerCertificate().raw;
      const spki = new X509Certificate(der).publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
      if (!samePin(publicKeyPin(spki), backend.pin)) return failed(new LinkRefused('pin'));
      settled();
      resolve(socket);
    });
  });
}
export function signature(socket: TLSSocket, nonce: string, agentId: string, privateKey: string): string {
  const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64url'), type: 'pkcs8', format: 'der' });
  return sign(null, proofMessage(socket, nonce, agentId), key).toString('base64url');
}
export async function reply(socket: TLSSocket, expected: string): Promise<Record<string, unknown>> {
  const message = await readMessage(socket, LINK_BUNDLE_BYTES, 30_000);
  if (message.type === 'refused') throw new LinkRefused(String(message.reason));
  if (message.type !== expected) throw new Error('link_message_invalid');
  return message;
}
export interface HelloOptions {
  readonly agentId: string;
  readonly privateKey: string;
  readonly purpose: 'tunnel' | 'bundle';
  readonly facts?: Pick<AgentProof, 'credential' | 'journalAuthority' | 'nextPublicKey'>;
}
/** Says who this is and proves it; the caller reads what the backend answers for the purpose. */
export async function hello(socket: TLSSocket, options: HelloOptions): Promise<void> {
  const { agentId, purpose, privateKey, facts } = options;
  sendMessage(socket, { v: LINK_VERSION, type: 'hello', purpose, agentId, release: AGENT_RELEASE });
  const challenge = await reply(socket, 'challenge');
  sendMessage(socket, {
    type: 'proof',
    signature: signature(socket, String(challenge.nonce), agentId, privateKey),
    ...(purpose === 'tunnel' ? { ...facts, now: Date.now() } : facts),
  });
}
