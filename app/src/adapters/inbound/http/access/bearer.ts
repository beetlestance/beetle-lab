import { createHash, randomBytes } from 'node:crypto';

/**
 * A personal token is `blt_` and 43 base64url characters; the installation token of decision 059 had the 43 only. A
 * connection's access token (decision 082) is `bla_` and 43.
 */
export const TOKEN_PREFIX = 'blt_';
const LAB_TOKEN = /^(?:bl[ta]_)?[A-Za-z0-9_-]{43}$/;
const MAX_BEARER = 8192;

export function newToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}
/** SHA-256 of the presented token, base64url: the only form of a token that persists. */
export function tokenDigest(token: string): string {
  return createHash('sha256').update(token, 'ascii').digest('base64url');
}
export type Bearer =
  { readonly kind: 'lab'; readonly token: string } | { readonly kind: 'jwt'; readonly token: string };
/** `Bearer <token>` in any case of the scheme; a Lab token has no dots, a provider token (a JWT) has two. */
export function parseBearer(header: string | undefined): Bearer | undefined {
  const match = header === undefined || header.length > MAX_BEARER + 7 ? null : /^Bearer ([\x21-\x7e]+)$/i.exec(header);
  const token = match?.[1];
  if (token === undefined) return undefined;
  if (LAB_TOKEN.test(token)) return { kind: 'lab', token };
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ? { kind: 'jwt', token } : undefined;
}
