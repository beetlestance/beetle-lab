import { randomUUID } from 'node:crypto';
import type { AccessStore, OAuthClient } from '../../../../ports/access.js';
import { uuidOf, type Seal } from './seal.js';

export const MAX_CLIENT_ID = 768;
const PREFIX = 'blc_';
const PURPOSE = 'client';
const SHAPE = /^blc_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/;

/** Whether this can be a client id of ours at all; anything else is refused before the store is asked. */
export const wellFormed = (clientId: string): boolean => clientId.length <= MAX_CLIENT_ID && SHAPE.test(clientId);
/** What the store calls a client. */
export const storageId = (clientId: string): string => uuidOf(clientId);

/**
 * Registration (RFC 7591) needs no credential, so it stores nothing: the client id is the registration, signed. A
 * client is stored once a signed-in person connects it, and is found there after a restart.
 */
export class Clients {
  constructor(
    private readonly lookup: AccessStore['getClient'],
    private readonly seal: Seal,
  ) {}
  /**
   * The new client id, or undefined when what was registered does not fit in one. Each registration is its own client:
   * the same program on two machines registers the same values, and must not replace the other's connection.
   */
  issue(name: string, redirectUris: readonly string[]): string | undefined {
    const id = `${PREFIX}${this.seal.seal(PURPOSE, { n: name, r: redirectUris, j: randomUUID() })}`;
    return id.length > MAX_CLIENT_ID ? undefined : id;
  }
  /** The client behind an id, under its storage id. The store is asked only for an id signed before a restart. */
  async find(clientId: string): Promise<OAuthClient | null> {
    if (!wellFormed(clientId)) return null;
    const signed = this.seal.open(PURPOSE, clientId.slice(PREFIX.length)) as { n: string; r: string[] } | undefined;
    if (signed) return { id: storageId(clientId), name: signed.n, redirectUris: signed.r };
    return this.lookup(storageId(clientId));
  }
}
