import { createPublicKey, verify, constants } from 'node:crypto';
import type { JsonWebKey, KeyObject } from 'node:crypto';
import type { MachineClaims } from '../../../../ports/access.js';
import type { ProviderKeys } from '../session/oidc-client.js';
import { OIDC_CLOCK_TOLERANCE_SECONDS } from '../session/oidc-client.js';

const KEY_TTL_MS = 10 * 60_000;
const REFETCH_MS = 30_000;
/** Asymmetric signatures only: never `none`, never an HMAC (a key set is public, so an HS token would be forged with it). */
const ALGORITHMS: Readonly<Record<string, { hash: string; family: 'RSA' | 'EC'; pss?: true; curve?: string }>> = {
  RS256: { hash: 'sha256', family: 'RSA' },
  RS384: { hash: 'sha384', family: 'RSA' },
  RS512: { hash: 'sha512', family: 'RSA' },
  PS256: { hash: 'sha256', family: 'RSA', pss: true },
  PS384: { hash: 'sha384', family: 'RSA', pss: true },
  PS512: { hash: 'sha512', family: 'RSA', pss: true },
  ES256: { hash: 'sha256', family: 'EC', curve: 'P-256' },
  ES384: { hash: 'sha384', family: 'EC', curve: 'P-384' },
  ES512: { hash: 'sha512', family: 'EC', curve: 'P-521' },
};
type Jwk = JsonWebKey & { kid?: string; use?: string; alg?: string };
/** Only an access token is a bearer: an ID token (typ `ID`, a nonce, `at_hash`) or a logout token (`events`) is not. */
const ACCESS_TYPES = new Set(['jwt', 'at+jwt']);
const notAccessToken = (header: Record<string, unknown>, claims: Record<string, unknown>): boolean =>
  (header.typ !== undefined && (typeof header.typ !== 'string' || !ACCESS_TYPES.has(header.typ.toLowerCase()))) ||
  claims.nonce !== undefined ||
  claims.at_hash !== undefined ||
  claims.events !== undefined;
/** The signing algorithm of an access token's header, or undefined for anything that must not be verified at all. */
function usable(header: Record<string, unknown> | undefined, claims: Record<string, unknown> | undefined) {
  if (!header || !claims || header.crit !== undefined || notAccessToken(header, claims)) return undefined;
  return typeof header.alg === 'string' ? ALGORITHMS[header.alg] : undefined;
}
/** The claims a Lab user or service account is matched on, and when the token stops being valid (ms). */
export type VerifiedClaims = MachineClaims & { readonly expiresAt: number };
interface Cache {
  readonly keys: readonly Jwk[];
  readonly fetchedAt: number;
}
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const segment = (part: string): Record<string, unknown> | undefined => {
  try {
    return record(JSON.parse(Buffer.from(part, 'base64url').toString('utf8')));
  } catch {
    return undefined;
  }
};
const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.length >= 1 && value.length <= max && !/[^\x20-\x7e]/.test(value) ? value : null;

/**
 * Decision 077: verifies a bearer access token the configured issuer issued, for this installation's audience.
 * Keys come from the issuer's key set (cached, refetched on an unknown `kid` at most every 30 seconds). Returns the
 * identity claims, or undefined for any failure: the caller answers `token_invalid` without saying why.
 */
export class MachineTokenVerifier {
  private cache: Cache | undefined;
  /** When the key set last failed to load: a broken or slow provider is not asked again for 30 seconds. */
  private failedAt = Number.NEGATIVE_INFINITY;
  constructor(
    private readonly provider: () => Promise<ProviderKeys>,
    private readonly audience: string,
    private readonly wallNow: () => number,
  ) {}
  async verify(token: string): Promise<VerifiedClaims | undefined> {
    try {
      const [head, body, signature] = token.split('.') as [string, string, string];
      const header = segment(head);
      const claims = segment(body);
      const algorithm = usable(header, claims);
      if (!header || !claims || !algorithm) return undefined;
      const provider = await this.provider();
      const key = await this.keyFor(provider, header, algorithm);
      if (!key || !this.signed(key, algorithm, `${head}.${body}`, signature)) return undefined;
      return this.accepted(claims, provider.issuer);
    } catch {
      return undefined;
    }
  }
  private accepted(claims: Record<string, unknown>, issuer: string): VerifiedClaims | undefined {
    if (claims.iss !== issuer || !this.current(claims) || !this.forUs(claims.aud)) return undefined;
    const subject = text(claims.sub, 255);
    if (subject === null) return undefined;
    const clientId = text(claims.azp, 255) ?? text(claims.client_id, 255);
    const displayName = text(claims.preferred_username, 256) ?? text(claims.name, 256) ?? clientId;
    return { issuer, subject, clientId, displayName, expiresAt: (claims.exp as number) * 1000 };
  }
  /** `exp` is required; `nbf` is honoured; both with the sign-in's clock tolerance. */
  private current({ exp, nbf }: Record<string, unknown>): boolean {
    const now = this.wallNow() / 1000;
    if (typeof exp !== 'number' || exp + OIDC_CLOCK_TOLERANCE_SECONDS <= now) return false;
    return nbf === undefined || (typeof nbf === 'number' && nbf - OIDC_CLOCK_TOLERANCE_SECONDS <= now);
  }
  private forUs(aud: unknown): boolean {
    return (Array.isArray(aud) ? aud : [aud]).includes(this.audience);
  }
  private signed(key: KeyObject, algorithm: (typeof ALGORITHMS)[string], data: string, signature: string): boolean {
    const options = algorithm.pss
      ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }
      : algorithm.family === 'EC'
        ? { key, dsaEncoding: 'ieee-p1363' as const }
        : { key };
    return verify(algorithm.hash, Buffer.from(data), options, Buffer.from(signature, 'base64url'));
  }
  private async keyFor(
    provider: ProviderKeys,
    header: Record<string, unknown>,
    algorithm: (typeof ALGORITHMS)[string],
  ): Promise<KeyObject | undefined> {
    const kid = typeof header.kid === 'string' ? header.kid : undefined;
    let found = this.select(await this.keys(provider, false), kid, header.alg as string, algorithm);
    if (!found && this.cache && this.wallNow() - this.cache.fetchedAt >= REFETCH_MS)
      found = this.select(await this.keys(provider, true), kid, header.alg as string, algorithm);
    return found && createPublicKey({ key: found, format: 'jwk' });
  }
  private select(keys: readonly Jwk[], kid: string | undefined, alg: string, algorithm: (typeof ALGORITHMS)[string]) {
    const fits = keys.filter(
      (key) =>
        key.kty === algorithm.family &&
        (key.use === undefined || key.use === 'sig') &&
        (key.alg === undefined || key.alg === alg) &&
        (algorithm.curve === undefined || key.crv === algorithm.curve),
    );
    if (kid !== undefined) return fits.find((key) => key.kid === kid);
    return fits.length === 1 ? fits[0] : undefined;
  }
  private async keys(provider: ProviderKeys, force: boolean): Promise<readonly Jwk[]> {
    const now = this.wallNow();
    if (!force && this.cache && now - this.cache.fetchedAt < KEY_TTL_MS) return this.cache.keys;
    if (now - this.failedAt < REFETCH_MS) throw new Error('key set unavailable');
    let set: Record<string, unknown> | undefined;
    try {
      set = record(await provider.fetchJson(provider.jwksUri));
    } catch (error) {
      this.failedAt = now;
      throw error;
    }
    const keys = Array.isArray(set?.keys) ? (set.keys as unknown[]).slice(0, 64).filter((key) => record(key)) : [];
    this.cache = { keys: keys as Jwk[], fetchedAt: now };
    return this.cache.keys;
  }
}
