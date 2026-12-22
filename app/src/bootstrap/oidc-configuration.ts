import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { OidcSettings } from '../adapters/inbound/http/session/oidc-client.js';

/** Decision 058: why the OIDC settings refused startup; each reason has one fixed operator hint. */
export type OidcConfigurationReason =
  | 'required'
  | 'not_network'
  | 'origin'
  | 'issuer'
  | 'client_id'
  | 'client_secret'
  | 'owner_email'
  | 'backchannel'
  | 'api_audience';
export class OidcConfigurationError extends Error {
  readonly code = 'configuration';
  constructor(
    readonly reason: OidcConfigurationReason,
    options?: ErrorOptions,
  ) {
    super('OIDC configuration refused', options);
    this.name = 'OidcConfigurationError';
  }
}
export const oidcConfigurationHints: Readonly<Record<OidcConfigurationReason, string>> = Object.freeze({
  required:
    'BEETLE_ACCESS=network requires OIDC sign-in: set BEETLE_OIDC_ISSUER, BEETLE_OIDC_CLIENT_ID, BEETLE_OIDC_CLIENT_SECRET (or _FILE) and BEETLE_OIDC_OWNER_EMAIL.\n',
  not_network:
    'BEETLE_OIDC_* settings apply only with BEETLE_ACCESS=network; remove them for a loopback installation.\n',
  origin: 'OIDC sign-in needs an https:// BEETLE_ORIGIN (BEETLE_EXTERNAL_ORIGIN).\n',
  issuer: 'BEETLE_OIDC_ISSUER must be an https:// issuer URL without user, query or fragment.\n',
  client_id: 'BEETLE_OIDC_CLIENT_ID must be 1 to 256 printable ASCII characters.\n',
  client_secret:
    'Set exactly one of BEETLE_OIDC_CLIENT_SECRET and BEETLE_OIDC_CLIENT_SECRET_FILE; the secret is 1 to 1024 printable ASCII characters and the file a regular file of at most 1 KiB.\n',
  owner_email: 'BEETLE_OIDC_OWNER_EMAIL must be one email address.\n',
  backchannel: 'BEETLE_OIDC_BACKCHANNEL_ORIGIN must be an http:// or https:// origin only (scheme, host and port).\n',
  api_audience:
    'BEETLE_OIDC_API_AUDIENCE must be 1 to 256 printable ASCII characters and differ from BEETLE_OIDC_CLIENT_ID; leave it unset to refuse provider bearer tokens.\n',
});
export interface OidcEnvironment {
  readonly BEETLE_OIDC_ISSUER?: string | undefined;
  readonly BEETLE_OIDC_CLIENT_ID?: string | undefined;
  readonly BEETLE_OIDC_CLIENT_SECRET?: string | undefined;
  readonly BEETLE_OIDC_CLIENT_SECRET_FILE?: string | undefined;
  readonly BEETLE_OIDC_OWNER_EMAIL?: string | undefined;
  readonly BEETLE_OIDC_BACKCHANNEL_ORIGIN?: string | undefined;
  readonly BEETLE_OIDC_API_AUDIENCE?: string | undefined;
}
const NAMES = [
  'BEETLE_OIDC_ISSUER',
  'BEETLE_OIDC_CLIENT_ID',
  'BEETLE_OIDC_CLIENT_SECRET',
  'BEETLE_OIDC_CLIENT_SECRET_FILE',
  'BEETLE_OIDC_OWNER_EMAIL',
  'BEETLE_OIDC_BACKCHANNEL_ORIGIN',
  'BEETLE_OIDC_API_AUDIENCE',
] as const;
/** An empty value counts as unset, as Compose passes unset names. */
const value = (environment: OidcEnvironment, name: (typeof NAMES)[number]) => environment[name] || undefined;
const printable = (text: string | undefined, max: number): text is string =>
  text !== undefined && text.length <= max && /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(text);
function refuseUnless(condition: unknown, reason: OidcConfigurationReason): asserts condition {
  if (!condition) throw new OidcConfigurationError(reason);
}

function issuerOf(text: string | undefined): URL {
  refuseUnless(text !== undefined && text.length <= 1024 && URL.canParse(text), 'issuer');
  const issuer = new URL(text);
  refuseUnless(
    issuer.protocol === 'https:' && !issuer.username && !issuer.password && !issuer.search && !issuer.hash,
    'issuer',
  );
  refuseUnless(/^[\x21-\x7e]+$/.test(issuer.href), 'issuer');
  return issuer;
}
function backchannelOf(text: string | undefined): URL | undefined {
  if (text === undefined) return undefined;
  refuseUnless(/^https?:\/\/[^\s\\/@?#]+\/?$/i.test(text) && URL.canParse(text), 'backchannel');
  return new URL(new URL(text).origin);
}
/** A regular file read without following a link; the trailing newline Docker secrets carry is dropped. */
async function secretFile(path: string): Promise<string> {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      refuseUnless(info.isFile() && info.size >= 1 && info.size <= 1025, 'client_secret');
      return (await handle.readFile('utf8')).replace(/\r?\n$/, '');
    } finally {
      await handle.close();
    }
  } catch (error) {
    throw new OidcConfigurationError('client_secret', { cause: error });
  }
}
/** The client secret from exactly one of BEETLE_OIDC_CLIENT_SECRET and its _FILE form. */
export async function clientSecret(environment: OidcEnvironment): Promise<string> {
  const direct = value(environment, 'BEETLE_OIDC_CLIENT_SECRET');
  const file = value(environment, 'BEETLE_OIDC_CLIENT_SECRET_FILE');
  refuseUnless((direct === undefined) !== (file === undefined), 'client_secret');
  if (file !== undefined) refuseUnless(file.startsWith('/') && file.length <= 4096, 'client_secret');
  const secret = direct ?? (await secretFile(file!));
  refuseUnless(printable(secret, 1024), 'client_secret');
  return secret;
}

/**
 * Decision 058: network access requires OIDC and loopback access refuses it. The issuer must be
 * HTTPS; the optional backchannel origin carries only server-side requests to the issuer's origin.
 */
export async function readOidcSettings(
  environment: OidcEnvironment,
  access: 'local' | 'network',
  externalOrigin: string,
): Promise<OidcSettings | undefined> {
  const present = NAMES.some((name) => value(environment, name) !== undefined);
  if (access === 'local') {
    refuseUnless(!present, 'not_network');
    return undefined;
  }
  refuseUnless(present, 'required');
  refuseUnless(URL.canParse(externalOrigin) && new URL(externalOrigin).protocol === 'https:', 'origin');
  const issuer = issuerOf(value(environment, 'BEETLE_OIDC_ISSUER'));
  const clientId = value(environment, 'BEETLE_OIDC_CLIENT_ID');
  refuseUnless(printable(clientId, 256), 'client_id');
  const ownerEmail = value(environment, 'BEETLE_OIDC_OWNER_EMAIL');
  refuseUnless(
    ownerEmail !== undefined && ownerEmail.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(ownerEmail),
    'owner_email',
  );
  // Provider bearer tokens are accepted only for an audience set on purpose and not the web client's own: an ID token
  // is issued to that client, so it must never pass as an API token.
  const apiAudience = value(environment, 'BEETLE_OIDC_API_AUDIENCE');
  refuseUnless(apiAudience === undefined || (printable(apiAudience, 256) && apiAudience !== clientId), 'api_audience');
  const backchannelOrigin = backchannelOf(value(environment, 'BEETLE_OIDC_BACKCHANNEL_ORIGIN'));
  return Object.freeze({
    issuer,
    clientId,
    clientSecret: await clientSecret(environment),
    ownerEmail,
    ...(apiAudience === undefined ? {} : { apiAudience }),
    ...(backchannelOrigin ? { backchannelOrigin } : {}),
  });
}
