import { createHash, createHmac } from 'node:crypto';
import { uriEncode } from './config.js';

/** Resolved AWS credentials; never logged, stored or put in an error. */
export interface Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  /** Wall-clock milliseconds after which these must be resolved again. */
  readonly expiresAt?: number;
}
export interface SignInput {
  readonly method: string;
  readonly host: string;
  /** Already URI-encoded canonical path (`config.address`). */
  readonly path: string;
  /** Raw query parameters; encoded and sorted here. */
  readonly query: Readonly<Record<string, string>>;
  /** Lower-case names; every one is signed. */
  readonly headers: Readonly<Record<string, string>>;
  /** Lower-case hex SHA-256 of the body. */
  readonly payloadHash: string;
  readonly region: string;
  readonly now: Date;
}
export const EMPTY_SHA256 = createHash('sha256').digest('hex');
const SERVICE = 's3';

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest();
}
function stamp(now: Date): { date: string; time: string } {
  const time = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  return { date: time.slice(0, 8), time };
}
let cachedKey: { scope: string; secret: string; key: Buffer } | undefined;
function signingKey(secret: string, date: string, region: string): Buffer {
  const scope = `${date}/${region}`;
  if (cachedKey?.scope === scope && cachedKey.secret === secret) return cachedKey.key;
  const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), SERVICE), 'aws4_request');
  cachedKey = { scope, secret, key };
  return key;
}
export function canonicalQuery(query: Readonly<Record<string, string>>): string {
  return Object.entries(query)
    .map(([name, value]) => [uriEncode(name), uriEncode(value)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
}
function canonicalHeaders(headers: Readonly<Record<string, string>>): { text: string; signed: string } {
  const entries = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, ' ')] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    text: entries.map(([name, value]) => `${name}:${value}\n`).join(''),
    signed: entries.map(([name]) => name).join(';'),
  };
}
/**
 * AWS Signature Version 4 for S3, header form. Returns the complete header set to send:
 * the input headers plus host, x-amz-date, x-amz-content-sha256, the session token when
 * present, and authorization.
 */
export function signRequest(input: SignInput, credentials: Credentials): Record<string, string> {
  const { date, time } = stamp(input.now);
  const headers: Record<string, string> = {
    ...input.headers,
    host: input.host,
    'x-amz-date': time,
    'x-amz-content-sha256': input.payloadHash,
  };
  if (credentials.sessionToken) headers['x-amz-security-token'] = credentials.sessionToken;
  const canonical = canonicalHeaders(headers);
  const request = [
    input.method,
    input.path,
    canonicalQuery(input.query),
    canonical.text,
    canonical.signed,
    input.payloadHash,
  ].join('\n');
  const scope = `${date}/${input.region}/${SERVICE}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', time, scope, createHash('sha256').update(request).digest('hex')].join('\n');
  const signature = createHmac('sha256', signingKey(credentials.secretAccessKey, date, input.region))
    .update(toSign)
    .digest('hex');
  headers.authorization =
    `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, ` +
    `SignedHeaders=${canonical.signed}, Signature=${signature}`;
  return headers;
}
