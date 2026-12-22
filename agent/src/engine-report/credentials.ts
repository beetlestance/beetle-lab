import { createHmac, timingSafeEqual } from 'node:crypto';
import { ENGINE_LINK_NAME, ENGINE_LINK_TOKEN_TTL_MS } from '@beetle/contracts/engine-link';

export interface TokenFacts {
  readonly name: string;
  readonly epoch: number;
  readonly expiresAt: number;
}
const mac = (secret: Buffer, text: string): string => createHmac('sha256', secret).update(text).digest('base64url');
const same = (left: string, right: string): boolean =>
  left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right));
/**
 * Credentials for the engine's callback, all derived from the agent's own credential so they survive
 * an agent restart without being stored. The launch credential is the one value placed in the
 * container's environment: it only registers, and only once per attempt. Everything after that uses
 * a short-lived token held in the reporter's memory, one epoch at a time (decision 074).
 */
export class EngineCredentials {
  private readonly secret: Buffer;
  constructor(agentCredential: string) {
    this.secret = createHmac('sha256', agentCredential).update('beetle-lab.engine-link.v1').digest();
  }
  launch(name: string): string {
    return createHmac('sha256', this.secret).update(`launch\n${name}`).digest('hex');
  }
  validLaunch(name: string, presented: string): boolean {
    return same(this.launch(name), presented);
  }
  issue(name: string, epoch: number, now: number): { token: string; expiresAt: number } {
    const expiresAt = now + ENGINE_LINK_TOKEN_TTL_MS;
    const body = `${name}.${epoch}.${expiresAt}`;
    return { token: `${body}.${mac(this.secret, `token\n${body}`)}`, expiresAt };
  }
  /** The token's claims when its signature holds; expiry and staleness are the caller's to judge. */
  open(token: string): TokenFacts | undefined {
    const parts = token.split('.');
    if (parts.length < 4) return undefined;
    const signature = parts.pop()!;
    const [epochText, expiresText] = parts.splice(-2);
    const name = parts.join('.');
    const epoch = Number(epochText);
    const expiresAt = Number(expiresText);
    if (!ENGINE_LINK_NAME.test(name) || !Number.isSafeInteger(epoch) || epoch < 1 || !Number.isSafeInteger(expiresAt))
      return undefined;
    return same(signature, mac(this.secret, `token\n${name}.${epoch}.${expiresAt}`))
      ? { name, epoch, expiresAt }
      : undefined;
  }
}
