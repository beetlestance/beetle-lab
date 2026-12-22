import { createHash, createHmac } from 'node:crypto';

/** Resolved AWS credentials; never logged or put in an error. */
export interface Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string | undefined;
}
const hmac = (key: Buffer | string, value: string): Buffer => createHmac('sha256', key).update(value, 'utf8').digest();
export const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');
/** RFC 3986 percent-encoding as SigV4 wants it; `/` stays when the value is a path. */
export function encode(value: string, path = false): string {
  let out = '';
  for (const byte of Buffer.from(value, 'utf8')) {
    const char = String.fromCharCode(byte);
    out +=
      /[A-Za-z0-9\-._~]/u.test(char) || (path && char === '/')
        ? char
        : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}
const stamp = (now: Date): { date: string; time: string } => {
  const time = now
    .toISOString()
    .replace(/[-:]/gu, '')
    .replace(/\.\d{3}/u, '');
  return { date: time.slice(0, 8), time };
};
function signature(secret: string, region: string, date: string, toSign: string): string {
  const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), 's3'), 'aws4_request');
  return createHmac('sha256', key).update(toSign).digest('hex');
}
const query = (values: Readonly<Record<string, string>>): string =>
  Object.entries(values)
    .map(([name, value]) => [encode(name), encode(value)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
/** Who signs, for which region and at what time. */
export interface Signer {
  readonly credentials: Credentials;
  readonly region: string;
  readonly now: Date;
}
export interface Target {
  readonly method: string;
  readonly host: string;
  /** Already encoded. */
  readonly path: string;
}
/** Headers for one signed request whose body hashes to `payloadHash` (hex SHA-256). */
export function signHeaders(
  target: Target,
  extra: Readonly<Record<string, string>>,
  payloadHash: string,
  signer: Signer,
): Record<string, string> {
  const { credentials, region, now } = signer;
  const { date, time } = stamp(now);
  const headers: Record<string, string> = {
    ...extra,
    host: target.host,
    'x-amz-date': time,
    'x-amz-content-sha256': payloadHash,
  };
  if (credentials.sessionToken) headers['x-amz-security-token'] = credentials.sessionToken;
  const names = Object.keys(headers).sort();
  const canonical = names.map((name) => `${name}:${headers[name]!.trim()}\n`).join('');
  const request = [target.method, target.path, '', canonical, names.join(';'), payloadHash].join('\n');
  const scope = `${date}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', time, scope, sha256Hex(request)].join('\n');
  headers.authorization =
    `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, ` +
    `Signature=${signature(credentials.secretAccessKey, region, date, toSign)}`;
  return headers;
}
/** A query-signed GET URL an engine can use with no credentials of its own; it lapses after `expires` seconds. */
export function presignGet(target: Omit<Target, 'method'>, scheme: string, signer: Signer, expires: number): string {
  const { credentials, region, now } = signer;
  const { date, time } = stamp(now);
  const scope = `${date}/${region}/s3/aws4_request`;
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${credentials.accessKeyId}/${scope}`,
    'X-Amz-Date': time,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host',
    ...(credentials.sessionToken ? { 'X-Amz-Security-Token': credentials.sessionToken } : {}),
  };
  const request = ['GET', target.path, query(params), `host:${target.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', time, scope, sha256Hex(request)].join('\n');
  const signed = signature(credentials.secretAccessKey, region, date, toSign);
  return `${scheme}://${target.host}${target.path}?${query(params)}&X-Amz-Signature=${signed}`;
}
