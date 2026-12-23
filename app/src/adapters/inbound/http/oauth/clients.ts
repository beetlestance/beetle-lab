import type { AccessStore, OAuthClient } from '../../../../ports/access.js';
import { uuidOf, type Seal } from './seal.js';

export const MAX_CLIENT_ID = 768;
const PREFIX = 'blc_';
const PURPOSE = 'client';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What the store calls a client: the id itself when it is a UUID, else the UUID derived from it. */
export const storageId = (clientId: string): string => (UUID.test(clientId) ? clientId : uuidOf(clientId));

/**
 * Registration (RFC 7591) needs no credential, so it stores nothing: the client id is the registration, signed. A
 * client is stored once a signed-in person connects it, and is found there after a restart.
 */
export class Clients {
  constructor(
    private readonly store: AccessStore,
    private readonly seal: Seal,
  ) {}
  /** The new client id, or undefined when what was registered does not fit in one. */
  issue(name: string, redirectUris: readonly string[]): string | undefined {
    const id = `${PREFIX}${this.seal.seal(PURPOSE, { n: name, r: redirectUris })}`;
    return id.length > MAX_CLIENT_ID ? undefined : id;
  }
  /** The client behind an id, under its storage id. */
  async find(clientId: string): Promise<OAuthClient | null> {
    if (!clientId || clientId.length > MAX_CLIENT_ID) return null;
    const id = storageId(clientId);
    const stored = await this.store.getClient(id);
    if (stored) return stored;
    if (!clientId.startsWith(PREFIX)) return null;
    const signed = this.seal.open(PURPOSE, clientId.slice(PREFIX.length)) as { n: string; r: string[] } | undefined;
    return signed ? { id, name: signed.n, redirectUris: signed.r } : null;
  }
}
