import * as oidc from 'openid-client';

/** Decision 058: the operator's OpenID Connect provider for a network installation. */
export interface OidcSettings {
  /** HTTPS issuer; browsers and issuer validation always use it. */
  readonly issuer: URL;
  /** Optional private origin for server-side discovery, token and key requests to the issuer's origin. */
  readonly backchannelOrigin?: URL;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly ownerEmail: string;
  /** Decision 077: the audience a provider-issued bearer token must carry; absent refuses provider bearer tokens. */
  readonly apiAudience?: string;
}
export interface LoginChecks {
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
}
/** Verified ID token claims (plus userinfo names when the token had none). */
export interface Identity {
  readonly iss: string;
  readonly sub: string;
  readonly email?: unknown;
  readonly email_verified?: unknown;
  readonly name?: unknown;
  readonly given_name?: unknown;
  readonly family_name?: unknown;
  readonly preferred_username?: unknown;
}
export interface OidcClient {
  /** `again` asks the provider to show its sign-in form even when it has a session of its own. */
  authorize(callback: URL, checks: LoginChecks, again?: boolean): Promise<URL>;
  identify(callback: URL, checks: LoginChecks): Promise<Identity>;
  /** Decision 077: the issuer's own name and key-set address, and a fetch that honours the backchannel. */
  provider(): Promise<ProviderKeys>;
}
export interface ProviderKeys {
  readonly issuer: string;
  readonly jwksUri: string;
  readonly fetchJson: (url: string) => Promise<unknown>;
}
/** Seconds of clock difference tolerated on exp, iat and nbf. */
export const OIDC_CLOCK_TOLERANCE_SECONDS = 30;
/** Seconds a discovery, token, key or userinfo request may take. */
export const OIDC_REQUEST_TIMEOUT_SECONDS = 8;

const nameClaims = ['name', 'given_name', 'family_name', 'preferred_username'] as const;

/** The name claims of a userinfo answer, and nothing else from it. */
function namesFrom(info: Record<string, unknown>): Partial<Identity> {
  return Object.fromEntries(nameClaims.filter((key) => info[key] !== undefined).map((key) => [key, info[key]]));
}

/**
 * Requests to the issuer's origin go to the private origin instead, keeping their path and query;
 * a redirect there is refused rather than followed. Other origins (a key set elsewhere) are unchanged.
 */
export function backchannelFetch(issuer: URL, origin: URL): oidc.CustomFetch {
  return (input, options) => {
    const requested = new URL(input);
    const { body } = options;
    const init = {
      ...options,
      body: body instanceof Uint8Array ? Uint8Array.from(body) : (body ?? null),
      ...(body instanceof ReadableStream && { duplex: 'half' as const }),
    };
    if (requested.origin !== issuer.origin) return fetch(input, init);
    const destination = new URL(origin);
    destination.pathname = requested.pathname;
    destination.search = requested.search;
    return fetch(destination, { ...init, redirect: 'error' });
  };
}

/** Discovery runs on first use and again after a failure; no request at construction. */
export function oidcClient(settings: OidcSettings): OidcClient {
  let configuration: Promise<oidc.Configuration> | undefined;
  const discover = () =>
    (configuration ??= oidc
      .discovery(
        settings.issuer,
        settings.clientId,
        { client_secret: settings.clientSecret, [oidc.clockTolerance]: OIDC_CLOCK_TOLERANCE_SECONDS },
        undefined,
        {
          timeout: OIDC_REQUEST_TIMEOUT_SECONDS,
          execute: [oidc.enableNonRepudiationChecks],
          ...(settings.backchannelOrigin && {
            [oidc.customFetch]: backchannelFetch(settings.issuer, settings.backchannelOrigin),
          }),
        },
      )
      .catch((error: unknown) => {
        configuration = undefined;
        throw error;
      }));
  const keyFetch: typeof fetch = (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    return settings.backchannelOrigin && target.origin === settings.issuer.origin
      ? backchannelFetch(settings.issuer, settings.backchannelOrigin)(target.href, {
          ...init,
          method: 'GET',
          headers: {},
        } as never)
      : fetch(target, { ...init, redirect: 'error' });
  };
  return Object.freeze({
    async provider(): Promise<ProviderKeys> {
      const metadata = (await discover()).serverMetadata();
      if (!metadata.jwks_uri || !metadata.issuer) throw new Error('provider publishes no key set');
      return {
        issuer: metadata.issuer,
        jwksUri: metadata.jwks_uri,
        fetchJson: async (url: string) => {
          const reply = await keyFetch(url, { signal: AbortSignal.timeout(OIDC_REQUEST_TIMEOUT_SECONDS * 1000) });
          if (!reply.ok) throw new Error('key set unavailable');
          return reply.json();
        },
      };
    },
    async authorize(callback: URL, checks: LoginChecks, again?: boolean) {
      const config = await discover();
      return oidc.buildAuthorizationUrl(config, {
        redirect_uri: callback.href,
        scope: 'openid email profile',
        response_type: 'code',
        state: checks.state,
        nonce: checks.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(checks.verifier),
        code_challenge_method: 'S256',
        ...(again ? { prompt: 'login' } : {}),
      });
    },
    async identify(callback: URL, checks: LoginChecks): Promise<Identity> {
      const config = await discover();
      const tokens = await oidc.authorizationCodeGrant(config, callback, {
        expectedState: checks.state,
        expectedNonce: checks.nonce,
        pkceCodeVerifier: checks.verifier,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims?.sub) throw new Error('missing OIDC subject');
      if (nameClaims.some((key) => claims[key] !== undefined)) return claims;
      // No name in the ID token: ask userinfo for the name claims only. Sign-in does not depend on it.
      try {
        const info = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub);
        return { ...claims, ...namesFrom(info) };
      } catch {
        return claims;
      }
    },
  });
}
