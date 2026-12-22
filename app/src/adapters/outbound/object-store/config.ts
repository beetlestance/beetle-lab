import type { OutputBinding } from '../../../domain/output-owner/index.js';
import type { OutputFileRecord } from '../../../ports/output-bytes.js';
import { OutputByteError } from '../../../ports/output-bytes.js';
import { fields, outputLocation, uuid } from '../files/outputs/index.js';

/**
 * The store binding's S3 values (decision 044), as plain typed input. Nothing here is a
 * secret: credentials come from the AWS chain (`credentials.ts`), never from this object.
 */
export interface S3StoreConfig {
  readonly bucket: string;
  /** `https://host[:port]` by default; `http://` only when written explicitly. */
  readonly endpoint?: string;
  readonly region?: string;
  readonly prefix?: string;
  readonly forcePathStyle?: boolean;
  /** The installation ID the marker object must carry. */
  readonly installationId: string;
}
/** Validated, immutable store target. */
export interface S3Target {
  readonly protocol: 'http:' | 'https:';
  readonly hostname: string;
  readonly port: number;
  /** `scheme://host[:port]` of the endpoint, without the bucket. */
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  /** Empty, or slash-separated segments with no leading or trailing slash. */
  readonly prefix: string;
  readonly pathStyle: boolean;
  readonly installationId: string;
}
const OPTIONAL = ['endpoint', 'region', 'prefix', 'forcePathStyle'] as const;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION = /^[a-z0-9-]{1,32}$/;
const SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;
export const MARKER_NAME = 'beetle-installation.json';

function invalid(): never {
  throw new OutputByteError('invalid_input');
}
function names(input: object): string[] {
  return ['bucket', 'installationId', ...OPTIONAL.filter((name) => Object.hasOwn(input, name))];
}
function endpointUrl(value: unknown, region: string): URL {
  if (value === undefined) return new URL(`https://s3.${region}.amazonaws.com`);
  if (typeof value !== 'string' || value.length > 256) invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalid();
  }
  const extras = [url.username, url.password, url.search, url.hash].some(Boolean);
  if (!['http:', 'https:'].includes(url.protocol) || extras || url.pathname !== '/' || !url.hostname) invalid();
  return url;
}
function region(value: unknown): string {
  const region = value ?? 'us-east-1';
  if (typeof region !== 'string' || !REGION.test(region)) invalid();
  return region;
}
function pathStyle(value: unknown): boolean {
  if (value !== undefined && typeof value !== 'boolean') invalid();
  return value === true;
}
function prefix(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 512) invalid();
  const trimmed = value.endsWith('/') ? value.slice(0, -1) : value;
  if (trimmed === '') return '';
  const segments = trimmed.split('/');
  if (segments.some((part) => !SEGMENT.test(part) || part === '.' || part === '..')) invalid();
  return trimmed;
}
function bucket(value: unknown, pathStyle: boolean): string {
  if (typeof value !== 'string' || !BUCKET.test(value) || value.includes('..')) invalid();
  // A dotted bucket cannot match a wildcard certificate in a virtual-hosted name.
  if (!pathStyle && value.includes('.')) invalid();
  return value;
}
/** Refuses anything outside the documented shape with `invalid_input`; nothing is defaulted silently but the AWS endpoint. */
export function s3Target(input: S3StoreConfig): S3Target {
  if (input === null || typeof input !== 'object') invalid();
  const value = fields(input, names(input));
  const zone = region(value.region);
  const style = pathStyle(value.forcePathStyle);
  const url = endpointUrl(value.endpoint, zone);
  if (!uuid(value.installationId)) invalid();
  const protocol = url.protocol as 'http:' | 'https:';
  return Object.freeze({
    protocol,
    hostname: url.hostname,
    port: url.port ? Number(url.port) : protocol === 'https:' ? 443 : 80,
    endpoint: url.origin,
    region: zone,
    bucket: bucket(value.bucket, style),
    prefix: prefix(value.prefix),
    pathStyle: style,
    installationId: value.installationId,
  });
}
function under(target: S3Target, key: string): string {
  return target.prefix ? `${target.prefix}/${key}` : key;
}
/** Published bytes of one record: `<prefix>/published/[exports/]<org>/<workspace>/<owner>/<attempt>/<token>`. */
export function objectKey(target: S3Target, record: OutputFileRecord<OutputBinding>): string {
  const location = outputLocation(record);
  return under(target, ['published', ...location.components, location.name].join('/'));
}
/** Published bytes of one input: `<prefix>/inputs/<organisation>/<workspace>/<input>/<sha256>` (the local layout). */
export function inputKey(target: S3Target, path: string): string {
  return under(target, `inputs/${path}`);
}
export function markerKey(target: S3Target): string {
  return under(target, MARKER_NAME);
}
/** RFC 3986 unreserved characters stay; everything else is percent-encoded (SigV4). */
export function uriEncode(value: string, keepSlash = false): string {
  let out = '';
  for (const byte of Buffer.from(value, 'utf8')) {
    const char = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-._~]/.test(char) || (keepSlash && char === '/')) out += char;
    else out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}
/** Host header and canonical path for one key (virtual-hosted or path style). */
export function address(target: S3Target, key: string): { host: string; hostname: string; path: string } {
  const port = target.port === (target.protocol === 'https:' ? 443 : 80) ? '' : `:${target.port}`;
  const encoded = uriEncode(key, true);
  if (target.pathStyle) {
    return { host: `${target.hostname}${port}`, hostname: target.hostname, path: `/${target.bucket}/${encoded}` };
  }
  const hostname = `${target.bucket}.${target.hostname}`;
  return { host: `${hostname}${port}`, hostname, path: `/${encoded}` };
}
