/** Setup's conversations with the backend: first with a join token, later with the agent's key. */
import { LINK_VERSION, readJoinToken, sendMessage } from '@beetle/contracts/agent-link';
import type { TLSSocket } from 'node:tls';
import {
  AGENT_RELEASE,
  dial,
  hello,
  LinkRefused,
  newKeys,
  reply,
  signature,
  writeLinkState,
} from '../../../agent/src/link/index.js';
import type { LinkState } from '../../../agent/src/link/index.js';
import { captureCatalogue } from './catalogue.js';
import type { Catalogue } from './catalogue.js';
import { SetupRefusal } from './host.js';

export interface Joining {
  readonly socket: TLSSocket;
  readonly nonce: string;
  readonly pin: string;
  readonly address: string;
  readonly token: string;
  readonly catalogue: Catalogue;
}
/** The catalogue for an enrolled agent, or null when the backend does not know this key. */
export async function enrolledCatalogue(state: LinkState, address: string): Promise<Catalogue | null> {
  const socket = await dial({ address, pin: state.pin });
  try {
    await hello(socket, { agentId: state.agentId, privateKey: state.privateKey, purpose: 'bundle' });
    return captureCatalogue(await reply(socket, 'bundle'));
  } catch (error) {
    if (error instanceof LinkRefused && error.reason === 'credential') return null;
    throw error;
  } finally {
    socket.destroy();
  }
}
export async function startJoin(token: string, address: string): Promise<Joining> {
  const parsed = readJoinToken(token);
  if (!parsed) throw new SetupRefusal('BEETLE_JOIN_TOKEN is not a join token.');
  const socket = await dial({ address, pin: parsed.pin });
  sendMessage(socket, { v: LINK_VERSION, type: 'join', token, release: AGENT_RELEASE });
  const bundle = await reply(socket, 'bundle');
  const catalogue = captureCatalogue(bundle);
  if (catalogue.installationId !== parsed.installationId) throw new SetupRefusal('The token is for another backend.');
  return { socket, nonce: String(bundle.nonce), pin: parsed.pin, address, token, catalogue };
}
/** The key is on disk before the token is spent, so a lost answer is recovered by the key. */
export async function enrol(joining: Joining, journalAuthority: string, statePath: string): Promise<void> {
  const { socket, nonce, pin, address, catalogue } = joining;
  const keys = newKeys();
  await writeLinkState(statePath, {
    version: 1,
    backend: address,
    pin,
    agentId: catalogue.agentId,
    journalAuthority,
    privateKey: keys.privateKey,
    rotatedAtMs: Date.now(),
  });
  sendMessage(socket, {
    type: 'enrol',
    publicKey: keys.publicKey,
    journalAuthority,
    signature: signature(socket, nonce, catalogue.agentId, keys.privateKey),
  });
  await reply(socket, 'enrolled');
  socket.destroy();
}
