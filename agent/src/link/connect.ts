/** One connection to the backend's agent listener (decision 078): pinned TLS 1.3, then a signed hello. */
import { createPrivateKey, sign, X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { connect } from 'node:tls';
import type { TLSSocket } from 'node:tls';
import {
  LINK_BUNDLE_BYTES,
  LINK_HANDSHAKE_MS,
  LINK_VERSION,
  proofMessage,
  publicKeyPin,
  readMessage,
  samePin,
  sendMessage,
} from '@beetle/contracts/agent-link';
import type { AgentProof } from '@beetle/contracts/agent-link';
import packageJson from '../../package.json' with { type: 'json' };

export const AGENT_RELEASE: string = packageJson.version;

export class LinkRefused extends Error {
  constructor(readonly reason: string) {
    super('The backend refused this agent');
  }
}
export interface Backend {
  /** `host:port`, as the operator gave it. */
  readonly address: string;
  readonly pin: string;
}
export function backendAddress(address: string): { host: string; port: number } {
  const at = address.lastIndexOf(':');
  const host = address.slice(0, at).replace(/^\[|\]$/g, '');
  const port = Number(address.slice(at + 1));
  if (at < 1 || !host || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid backend address');
  return { host, port };
}
/** Resolves only once the peer proved it holds the pinned key; nothing is sent before that. */
export function dial(backend: Backend): Promise<TLSSocket> {
  const { host, port } = backendAddress(backend.address);
  return new Promise((resolve, reject) => {
    const socket = connect({
      host,
      port,
      minVersion: 'TLSv1.3',
      // The join token's pin is the trust anchor, not a certificate authority or a name.
      rejectUnauthorized: false,
      ...(isIP(host) ? {} : { servername: host }),
    });
    const timer = setTimeout(() => socket.destroy(new Error('link_timeout')), LINK_HANDSHAKE_MS);
    const failed = (error: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    socket.once('error', failed);
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      socket.off('error', failed);
      socket.on('error', () => socket.destroy());
      const der = socket.getPeerCertificate().raw;
      const spki = new X509Certificate(der).publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
      if (!samePin(publicKeyPin(spki), backend.pin)) return failed(new LinkRefused('pin'));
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
