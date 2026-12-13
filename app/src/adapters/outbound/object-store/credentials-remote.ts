import { open } from 'node:fs/promises';
import type { Credentials } from './sigv4.js';
import { S3Error, s3Fail } from './errors.js';
import type { Attempt } from './errors.js';
import { exchange } from './transport.js';
import type { HttpIo } from './transport.js';

const REPLY_BYTES = 16_384;
const TOKEN_FILE_BYTES = 16_384;
/** Each metadata request gets at most one second, and never more than the job has left. */
const REQUEST_MS = 1_000;
const ECS_HOST = 'http://169.254.170.2';
const IMDS_HOST = 'http://169.254.169.254';
/** Loopback and the documented ECS/EKS agent addresses may use plain HTTP. */
const PLAIN_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost', '169.254.170.2', '169.254.170.23', '[fd00:ec2::23]']);
type Env = Readonly<Record<string, string | undefined>>;

async function get(
  io: HttpIo,
  attempt: Attempt,
  request: { url: URL; method?: string; headers?: Record<string, string> },
): Promise<string> {
  attempt.check();
  const url = request.url;
  try {
    const reply = await exchange(io, {
      protocol: url.protocol as 'http:' | 'https:',
      hostname: url.hostname,
      port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
      method: request.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      headers: { host: url.host, ...request.headers },
      signal: attempt.signal,
      timeoutMs: Math.max(1, Math.min(REQUEST_MS, attempt.remainingMs())),
      maxBytes: REPLY_BYTES,
    });
    attempt.progress();
    if (reply.status !== 200) s3Fail('credentials');
    return reply.body.toString('utf8');
  } catch (error) {
    attempt.check();
    if (error instanceof S3Error) throw error;
    return s3Fail('credentials');
  }
}
/** `AccessKeyId`, `SecretAccessKey`, `Token` and `Expiration`, as ECS and IMDS both reply. */
function parseCredentials(text: string): Credentials {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(text) as Record<string, unknown>;
  } catch {
    s3Fail('credentials');
  }
  const { AccessKeyId: id, SecretAccessKey: secret, Token: token, Expiration: expiration } = value;
  if (typeof id !== 'string' || typeof secret !== 'string' || !id || !secret) s3Fail('credentials');
  const expiresAt = typeof expiration === 'string' ? Date.parse(expiration) : NaN;
  return {
    accessKeyId: id,
    secretAccessKey: secret,
    ...(typeof token === 'string' && token ? { sessionToken: token } : {}),
    ...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
  };
}
async function tokenFile(path: string): Promise<string> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch {
    s3Fail('credentials');
  }
  try {
    const buffer = Buffer.alloc(TOKEN_FILE_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > TOKEN_FILE_BYTES) s3Fail('credentials');
    return buffer.subarray(0, bytesRead).toString('utf8').trim();
  } finally {
    await handle.close();
  }
}
function containerUrl(env: Env): URL | undefined {
  const relative = env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI;
  const full = env.AWS_CONTAINER_CREDENTIALS_FULL_URI;
  if (relative) return new URL(relative, ECS_HOST);
  if (!full) return undefined;
  let url: URL;
  try {
    url = new URL(full);
  } catch {
    s3Fail('credentials');
  }
  if (url.protocol === 'https:' || (url.protocol === 'http:' && PLAIN_HOSTS.has(url.hostname))) return url;
  return s3Fail('credentials');
}
/** ECS task roles and EKS Pod Identity: `AWS_CONTAINER_CREDENTIALS_{RELATIVE,FULL}_URI`. */
export async function containerCredentials(env: Env, io: HttpIo, attempt: Attempt): Promise<Credentials | undefined> {
  const url = containerUrl(env);
  if (!url) return undefined;
  const file = env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE;
  const token = file ? await tokenFile(file) : env.AWS_CONTAINER_AUTHORIZATION_TOKEN;
  if (token !== undefined && /[\r\n]/.test(token)) s3Fail('credentials');
  return parseCredentials(await get(io, attempt, { url, headers: token ? { authorization: token } : {} }));
}
/** EC2 instance metadata, IMDSv2 only (a session token first; no v1 fallback). */
export async function imdsCredentials(env: Env, io: HttpIo, attempt: Attempt): Promise<Credentials> {
  let base: URL;
  try {
    base = new URL(env.AWS_EC2_METADATA_SERVICE_ENDPOINT || IMDS_HOST);
  } catch {
    s3Fail('credentials');
  }
  const session = await get(io, attempt, {
    url: new URL('/latest/api/token', base),
    method: 'PUT',
    headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '21600', 'content-length': '0' },
  });
  if (!/^[A-Za-z0-9+/=_-]{1,1024}$/.test(session)) s3Fail('credentials');
  const headers = { 'x-aws-ec2-metadata-token': session };
  const path = '/latest/meta-data/iam/security-credentials/';
  const role = (await get(io, attempt, { url: new URL(path, base), headers })).split('\n')[0]!.trim();
  if (!/^[\w+=,.@-]{1,128}$/.test(role)) s3Fail('credentials');
  return parseCredentials(await get(io, attempt, { url: new URL(path + role, base), headers }));
}
