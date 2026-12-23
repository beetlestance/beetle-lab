/** What a remote agent keeps to reach its backend: beside the journal, private, replaced atomically. */
import { generateKeyPairSync } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename } from 'node:fs/promises';

export interface LinkState {
  readonly version: 1;
  readonly backend: string;
  readonly pin: string;
  readonly agentId: string;
  readonly journalAuthority: string;
  readonly privateKey: string;
  /** Persisted before it is offered, so a lost answer never loses the key. */
  readonly nextPrivateKey?: string;
  readonly rotatedAtMs: number;
}
export interface AgentKeys {
  readonly publicKey: string;
  readonly privateKey: string;
}
export function newKeys(): AgentKeys {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  return { publicKey: publicKey.toString('base64url'), privateKey: privateKey.toString('base64url') };
}
export async function readLinkState(path: string): Promise<LinkState | null> {
  let text: string;
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      text = await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const state = JSON.parse(text) as LinkState;
  if (state.version !== 1 || !state.agentId || !state.privateKey || !state.backend || !state.pin)
    throw new Error('Invalid agent link state');
  return state;
}
export async function writeLinkState(path: string, state: LinkState): Promise<void> {
  const next = `${path}.next`;
  const handle = await open(next, 'w', 0o600);
  try {
    await handle.writeFile(JSON.stringify(state));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(next, path);
}
