import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * What an unauthenticated caller would otherwise make Lab remember travels with the caller instead, signed by a key
 * that lives as long as this process. There is nothing to fill and nothing to evict.
 */
export class Seal {
  private readonly key = randomBytes(32);
  private mac(purpose: string, body: string): Buffer {
    return createHmac('sha256', this.key).update(`${purpose}.${body}`).digest();
  }
  seal(purpose: string, value: object): string {
    const body = Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${body}.${this.mac(purpose, body).toString('base64url')}`;
  }
  /** The sealed value, or undefined unless this process sealed exactly this text for this purpose. */
  open(purpose: string, sealed: string): unknown {
    const [body, mac, ...rest] = sealed.split('.');
    if (!body || !mac || rest.length) return undefined;
    const sent = Buffer.from(mac, 'base64url');
    const made = this.mac(purpose, body);
    if (sent.length !== made.length || !timingSafeEqual(sent, made) || sent.toString('base64url') !== mac)
      return undefined;
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  }
}
/** A stable UUID for a longer identifier, so that the store keeps the one shape of client id. */
export function uuidOf(value: string): string {
  const bytes = createHash('sha256').update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
