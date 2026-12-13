import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Credentials } from './sigv4.js';
import { s3Fail } from './errors.js';
import type { Attempt } from './errors.js';
import type { HttpIo } from './transport.js';
import { containerCredentials, imdsCredentials } from './credentials-remote.js';

/** Process environment and home directory; tests pass their own, production passes none. */
export interface CredentialEnvironment {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string | undefined;
}
export interface CredentialSource {
  resolve(attempt: Attempt): Promise<Credentials>;
  /** Drops the cache after the store answered ExpiredToken or InvalidAccessKeyId. */
  invalidate(): void;
}
const FILE_BYTES = 65_536;
/** Static keys are re-read after five minutes, so rotated files are picked up. */
const STATIC_TTL_MS = 300_000;
/** Temporary keys are refreshed five minutes before they expire. */
const REFRESH_MARGIN_MS = 300_000;
const UNSUPPORTED = [
  'role_arn',
  'source_profile',
  'credential_process',
  'credential_source',
  'sso_session',
  'sso_start_url',
  'web_identity_token_file',
];
type Section = Record<string, string>;

/** Bounded read; an absent file is undefined, a larger one is refused. */
async function readSmall(path: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return undefined;
    s3Fail('credentials');
  }
  try {
    const buffer = Buffer.alloc(FILE_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > FILE_BYTES) s3Fail('credentials');
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}
/** The INI subset the AWS shared files use: `[section]`, `key = value`, `#`/`;` comments. */
export function parseIni(text: string): Map<string, Section> {
  const sections = new Map<string, Section>();
  let current: Section | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const header = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
    if (header) {
      current = sections.get(header[1]!) ?? {};
      sections.set(header[1]!, current);
      continue;
    }
    const pair = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(line);
    if (pair && current) current[pair[1]!.toLowerCase()] = pair[2]!.trim();
  }
  return sections;
}
function fromEnv(env: CredentialEnvironment['env']): Credentials | undefined {
  const id = env.AWS_ACCESS_KEY_ID;
  const secret = env.AWS_SECRET_ACCESS_KEY;
  if (!id && !secret) return undefined;
  if (!id || !secret) s3Fail('credentials');
  return {
    accessKeyId: id,
    secretAccessKey: secret,
    ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}),
  };
}
/** The shared files' paths: explicit variables first, then `~/.aws`. */
function sharedPaths(environment: CredentialEnvironment): { credentials?: string; config?: string } {
  const { env, home } = environment;
  const base = home ? join(home, '.aws') : undefined;
  const credentials = env.AWS_SHARED_CREDENTIALS_FILE || (base && join(base, 'credentials'));
  const config = env.AWS_CONFIG_FILE || (base && join(base, 'config'));
  return { ...(credentials ? { credentials } : {}), ...(config ? { config } : {}) };
}
async function section(path: string | undefined, name: string): Promise<Section | undefined> {
  const text = path ? await readSmall(path) : undefined;
  return text === undefined ? undefined : parseIni(text).get(name);
}
async function profileSection(environment: CredentialEnvironment): Promise<Section | undefined> {
  const profile = environment.env.AWS_PROFILE || 'default';
  const paths = sharedPaths(environment);
  const fromConfig = await section(paths.config, profile === 'default' ? 'default' : `profile ${profile}`);
  const fromCredentials = await section(paths.credentials, profile);
  if (!fromConfig && !fromCredentials) {
    if (environment.env.AWS_PROFILE) s3Fail('credentials');
    return undefined;
  }
  return { ...fromConfig, ...fromCredentials };
}
async function fromFiles(environment: CredentialEnvironment): Promise<Credentials | undefined> {
  const section = await profileSection(environment);
  if (!section) return undefined;
  const id = section.aws_access_key_id;
  const secret = section.aws_secret_access_key;
  if (id && secret) {
    return {
      accessKeyId: id,
      secretAccessKey: secret,
      ...(section.aws_session_token ? { sessionToken: section.aws_session_token } : {}),
    };
  }
  // A role, SSO or process profile needs STS or a helper; refuse rather than fall through.
  if (id || secret || UNSUPPORTED.some((key) => key in section)) s3Fail('credentials');
  return undefined;
}
/**
 * The supported subset of the standard AWS chain, in its order: environment keys; the shared
 * credentials and config files for `AWS_PROFILE` (static keys only); ECS/EKS container
 * credentials; EC2 instance metadata (IMDSv2). Web identity, SSO, assume-role profiles and
 * `credential_process` are refused with `credentials`, never skipped.
 */
async function chain(environment: CredentialEnvironment, io: HttpIo, attempt: Attempt): Promise<Credentials> {
  const { env } = environment;
  const local = fromEnv(env) ?? (await fromFiles(environment));
  if (local) return local;
  if (env.AWS_WEB_IDENTITY_TOKEN_FILE || env.AWS_ROLE_ARN) s3Fail('credentials');
  const container = await containerCredentials(env, io, attempt);
  if (container) return container;
  if (env.AWS_EC2_METADATA_DISABLED?.toLowerCase() === 'true') s3Fail('credentials');
  return imdsCredentials(env, io, attempt);
}
export function processEnvironment(): CredentialEnvironment {
  let home: string | undefined;
  try {
    home = homedir();
  } catch {
    home = undefined;
  }
  return { env: process.env, home };
}
/** One cached chain per store; concurrent callers share one resolution. */
export function credentialChain(environment: CredentialEnvironment, io: HttpIo, now: () => number): CredentialSource {
  let cached: { credentials: Credentials; until: number } | undefined;
  let pending: Promise<Credentials> | undefined;
  const refresh = async (attempt: Attempt): Promise<Credentials> => {
    const credentials = await chain(environment, io, attempt);
    const expires = credentials.expiresAt;
    const until = expires === undefined ? now() + STATIC_TTL_MS : Math.max(now() + 60_000, expires - REFRESH_MARGIN_MS);
    cached = { credentials, until };
    return credentials;
  };
  return {
    resolve(attempt) {
      if (cached && cached.until > now()) return Promise.resolve(cached.credentials);
      pending ??= refresh(attempt).finally(() => {
        pending = undefined;
      });
      return pending;
    },
    invalidate() {
      cached = undefined;
    },
  };
}
