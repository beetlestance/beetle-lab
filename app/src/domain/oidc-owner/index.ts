import { encodeJson } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import { requireRule } from '../namespaces/index.js';

/**
 * Decision 058: the provider account that owns a network installation. The first sign-in with the
 * configured owner email, verified, claims it; later sign-ins match the issuer and subject only.
 * `ownerEmail` is the configured address the claim was made for: a changed configuration (issuer
 * or owner email) lets a new verified sign-in claim the installation again. `email` and `name`
 * are what the provider last said, for display only.
 */
export interface OidcOwner {
  readonly issuer: string;
  readonly subject: string;
  readonly ownerEmail: string;
  readonly email: string | null;
  readonly name: string | null;
  readonly claimedAt: string;
}
export interface OidcOwnerRecord {
  readonly version: number;
  readonly owner: OidcOwner | null;
}
const KEYS = ['issuer', 'subject', 'ownerEmail', 'email', 'name', 'claimedAt'] as const;
/** Text without control characters, of at most `max` UTF-16 units. */
function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= max && !/\p{Cc}/u.test(value);
}
/** Printable ASCII: an issuer URL, or a subject (OIDC Core: at most 255 ASCII characters). */
function ascii(value: unknown, max: number): value is string {
  return text(value, max) && /^[\x20-\x7e]+$/.test(value);
}
/** Byte bounds of the serialized owner and record (UTF-8 names and emails at 4 bytes a unit). */
export const OIDC_OWNER_JSON_BYTES = 6144;
export const OIDC_OWNER_RECORD_BYTES = 6656;
export function emailText(value: unknown): value is string {
  return text(value, 254) && /^[^\s@]+@[^\s@]+$/.test(value);
}
export function captureOidcOwner(input: unknown): OidcOwner | null {
  const value: unknown = JSON.parse(encodeJson(input, OIDC_OWNER_JSON_BYTES));
  if (value === null) return null;
  requireRule(value !== null && typeof value === 'object' && !Array.isArray(value));
  const record = value as Record<string, unknown>;
  requireRule(Object.keys(record).length === KEYS.length && KEYS.every((key) => Object.hasOwn(record, key)));
  requireRule(ascii(record.issuer, 1024) && ascii(record.subject, 255) && emailText(record.ownerEmail));
  requireRule(record.email === null || emailText(record.email));
  requireRule(record.name === null || text(record.name, 256));
  requireRule(validateApi('RunTimestamp', record.claimedAt).ok);
  return Object.freeze(record as unknown as OidcOwner);
}
export function captureOidcOwnerRecord(input: unknown): OidcOwnerRecord {
  if (input && typeof input === 'object')
    requireRule(!Object.is(Object.getOwnPropertyDescriptor(input, 'version')?.value, -0));
  const value: unknown = JSON.parse(encodeJson(input, OIDC_OWNER_RECORD_BYTES));
  requireRule(value !== null && typeof value === 'object' && !Array.isArray(value));
  const record = value as Record<string, unknown>;
  requireRule(Object.keys(record).length === 2 && Object.hasOwn(record, 'version') && Object.hasOwn(record, 'owner'));
  requireRule(typeof record.version === 'number' && Number.isSafeInteger(record.version) && record.version >= 0);
  const owner = captureOidcOwner(record.owner);
  requireRule((record.version === 0) === (owner === null));
  return Object.freeze({ version: record.version, owner });
}
