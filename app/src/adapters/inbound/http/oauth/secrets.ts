import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const PART = 43;
export const secret = (): string => randomBytes(32).toString('base64url');
/** The only form of a code or token that is kept. */
export const digestOf = (value: string): string => createHash('sha256').update(value, 'ascii').digest('base64url');
export const newAccessToken = (): string => `bla_${secret()}`;
/**
 * A refresh token is `blr_`, a family that stays for the life of the connection, and a part that changes on every use.
 * A known family with an old second part is a token used twice.
 */
export const refreshToken = (family: string): string => `blr_${family}${secret()}`;
export function refreshFamily(token: string): string | undefined {
  return /^blr_[A-Za-z0-9_-]{86}$/.test(token) ? token.slice(4, 4 + PART) : undefined;
}
/** Decision 082: S256 only. */
export function provesChallenge(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const left = Buffer.from(digestOf(verifier));
  const right = Buffer.from(challenge);
  return left.length === right.length && timingSafeEqual(left, right);
}
