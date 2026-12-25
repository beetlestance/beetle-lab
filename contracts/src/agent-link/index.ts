/**
 * The link a remote agent dials to its backend (decision 078). TLS 1.3 only. Each connection opens with a few
 * newline-delimited JSON messages; a `tunnel` connection then waits and carries one backend request as the
 * unchanged runner HTTP. Server-side only: nothing here runs in a browser.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';

export * from './address.js';
export * from './input-transfer.js';
export * from './secret-transfer.js';
export * from './split-writes.js';

export const LINK_VERSION = 1;
export const LINK_MESSAGE_BYTES = 4096;
/** The catalogue reply to setup is the only larger message. */
export const LINK_BUNDLE_BYTES = 131_072;
export const LINK_HANDSHAKE_MS = 5000;
/** The backend replaces a parked connection this old; the agent gives up on it half a minute later. */
export const PARKED_BACKEND_MS = 60_000;
export const PARKED_AGENT_MS = 90_000;
const EXPORTER_LABEL = 'EXPORTER-beetle-agent';
const TOKEN_PREFIX = 'blja_';

export type AgentHello =
  | { readonly v: 1; readonly type: 'join'; readonly token: string; readonly release: string }
  | {
      readonly v: 1;
      readonly type: 'hello';
      readonly purpose: 'tunnel' | 'bundle';
      readonly agentId: string;
      readonly release: string;
    };
export interface AgentProof {
  readonly type: 'proof';
  readonly signature: string;
  /** Tunnel only: the bearer credential of the agent's runner listener, its journal and its clock. */
  readonly credential?: string;
  readonly journalAuthority?: string;
  readonly now?: number;
  /** Key rotation: stored once this proof, signed with the current key, is accepted. */
  readonly nextPublicKey?: string;
}
export interface AgentEnrolMessage {
  readonly type: 'enrol';
  readonly publicKey: string;
  readonly journalAuthority: string;
  readonly signature: string;
}

export interface JoinToken {
  readonly installationId: string;
  readonly pin: string;
}
const uuidBytes = (id: string): Buffer => Buffer.from(id.replaceAll('-', ''), 'hex');
function uuidText(bytes: Buffer): string {
  const h = bytes.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
/** `secret` is 32 fresh random bytes; the backend keeps only the digest of the whole token. */
export function joinToken(installationId: string, pin: string, secret: Buffer): string {
  return `${TOKEN_PREFIX}${uuidBytes(installationId).toString('base64url')}.${pin}.${secret.toString('base64url')}`;
}
export function readJoinToken(token: string): JoinToken | null {
  const parts = /^blja_([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]{43}$/.exec(token);
  if (!parts) return null;
  return { installationId: uuidText(Buffer.from(parts[1]!, 'base64url')), pin: parts[2]! };
}
export function tokenDigest(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}
/** SHA-256 of the listener's public key: what a join token pins. */
export function publicKeyPin(spki: Buffer): string {
  return createHash('sha256').update(spki).digest('base64url');
}
export function samePin(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
/** What an agent signs: bound to this TLS channel and to the server's fresh nonce. */
export function proofMessage(socket: TLSSocket, nonce: string, agentId: string): Buffer {
  const exporter = socket.exportKeyingMaterial(32, EXPORTER_LABEL, Buffer.alloc(0));
  return Buffer.from(`beetle-agent-v1\n${exporter.toString('hex')}\n${nonce}\n${agentId}`);
}
export function sendMessage(socket: Socket, message: object): void {
  socket.write(`${JSON.stringify(message)}\n`);
}
/**
 * One newline-delimited JSON object. Bytes after the newline stay on the paused socket. Rejects on a long
 * line, bad JSON, close or silence.
 */
export function readMessage(
  socket: Socket,
  limit = LINK_MESSAGE_BYTES,
  timeoutMs = LINK_HANDSHAKE_MS,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const done = (error: Error | null, value?: Record<string, unknown>) => {
      clearTimeout(timer);
      socket.pause();
      socket.off('data', data).off('close', gone).off('error', gone);
      if (error) reject(error);
      else resolve(value!);
    };
    const gone = () => done(new Error('link_closed'));
    const data = (chunk: Buffer) => {
      const end = chunk.indexOf(10);
      size += end === -1 ? chunk.length : end;
      if (size > limit) return done(new Error('link_message_too_large'));
      chunks.push(end === -1 ? chunk : chunk.subarray(0, end));
      if (end === -1) return;
      socket.pause();
      if (end + 1 < chunk.length) socket.unshift(chunk.subarray(end + 1));
      done(...parsed(Buffer.concat(chunks)));
    };
    const timer = setTimeout(() => done(new Error('link_timeout')), timeoutMs);
    socket.on('data', data).once('close', gone).once('error', gone);
    socket.resume();
  });
}
function parsed(line: Buffer): [Error | null, Record<string, unknown>?] {
  try {
    const value = JSON.parse(line.toString('utf8')) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) return [null, value as Record<string, unknown>];
  } catch {
    // Falls through to the refusal below.
  }
  return [new Error('link_message_invalid')];
}
