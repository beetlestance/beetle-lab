import type { Identity as StoredIdentity } from '../../../../ports/access.js';
import type { Identity } from './oidc-client.js';

const EMAIL = /^[^\s@]+@[^\s@]+$/;
function cleanEmail(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length >= 3 &&
    value.length <= 254 &&
    !/\p{Cc}/u.test(value) &&
    EMAIL.test(value)
    ? value
    : null;
}
function cleanName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\p{Cc}/gu, '').trim();
  return text ? text.slice(0, 256) : undefined;
}
function displayName(identity: Identity): string | null {
  const given = cleanName(identity.given_name);
  const family = cleanName(identity.family_name);
  const parts = [given, family].filter((part) => part !== undefined).join(' ');
  return cleanName(identity.name) ?? cleanName(parts) ?? cleanName(identity.preferred_username) ?? null;
}
/**
 * Decision 077: the person a verified ID token names. The key is the issuer and subject (an OIDC subject is at
 * most 255 ASCII characters); email and name only decorate and are refreshed at each sign-in.
 */
export function storedIdentity(identity: Identity): StoredIdentity | undefined {
  if (typeof identity.sub !== 'string' || !/^[\x20-\x7e]{1,255}$/.test(identity.sub)) return undefined;
  if (typeof identity.iss !== 'string' || !/^[\x20-\x7e]{1,1024}$/.test(identity.iss)) return undefined;
  return {
    issuer: identity.iss,
    subject: identity.sub,
    email: cleanEmail(identity.email),
    emailVerified: identity.email_verified === true,
    name: displayName(identity),
  };
}
