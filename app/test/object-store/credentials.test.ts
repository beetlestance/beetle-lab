import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { credentialChain, parseIni } from '../../src/adapters/outbound/object-store/credentials.js';
import type { CredentialEnvironment } from '../../src/adapters/outbound/object-store/credentials.js';
import { nativeIo } from '../../src/adapters/outbound/object-store/transport.js';
import type { Attempt } from '../../src/adapters/outbound/object-store/errors.js';

let home: string; let server: Server | undefined; const io = nativeIo();
const seen: IncomingMessage[] = [];
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'beetle-aws-')); await mkdir(join(home, '.aws')); seen.length = 0; });
afterEach(async () => { await rm(home, { recursive: true, force: true }); if (server) await new Promise((resolve) => server!.close(resolve)); server = undefined; io.close(); });
const attempt: Attempt = { signal: new AbortController().signal, check: () => undefined, progress: () => undefined, remainingMs: () => 5000 };
const resolve = (env: Record<string, string>, now = () => 1000) => credentialChain({ env, home } satisfies CredentialEnvironment, io, now).resolve(attempt);
async function serve(routes: Record<string, (req: IncomingMessage) => [number, string]>): Promise<string> {
  server = createServer((req, res) => { seen.push(req); const route = routes[`${req.method} ${req.url}`]; const [status, body] = route ? route(req) : [404, '']; res.writeHead(status); res.end(body); });
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const creds = (id: string, expiration = '2030-01-01T00:00:00Z') => JSON.stringify({ AccessKeyId: id, SecretAccessKey: 's', Token: 't', Expiration: expiration });

it('takes environment keys first, with an optional session token', async () => {
  await writeFile(join(home, '.aws', 'credentials'), '[default]\naws_access_key_id = FILE\naws_secret_access_key = s\n');
  expect(await resolve({ AWS_ACCESS_KEY_ID: 'ENV', AWS_SECRET_ACCESS_KEY: 'x', AWS_SESSION_TOKEN: 'tok' })).toEqual({ accessKeyId: 'ENV', secretAccessKey: 'x', sessionToken: 'tok' });
  await expect(resolve({ AWS_ACCESS_KEY_ID: 'ENV' })).rejects.toMatchObject({ kind: 'credentials' });
});
it('reads the shared credentials and config files for the selected profile', async () => {
  await writeFile(join(home, '.aws', 'credentials'), '# c\n[default]\naws_access_key_id = DEF\naws_secret_access_key = s1\n[work]\naws_access_key_id=WORK\naws_secret_access_key=s2\n');
  await writeFile(join(home, '.aws', 'config'), '[profile cfg]\naws_access_key_id = CFG\naws_secret_access_key = s3\naws_session_token = t3\n');
  expect(await resolve({})).toMatchObject({ accessKeyId: 'DEF' });
  expect(await resolve({ AWS_PROFILE: 'work' })).toMatchObject({ accessKeyId: 'WORK', secretAccessKey: 's2' });
  expect(await resolve({ AWS_PROFILE: 'cfg' })).toEqual({ accessKeyId: 'CFG', secretAccessKey: 's3', sessionToken: 't3' });
  await expect(resolve({ AWS_PROFILE: 'missing' })).rejects.toMatchObject({ kind: 'credentials' });
  const other = join(home, 'elsewhere'); await writeFile(other, '[default]\naws_access_key_id = ALT\naws_secret_access_key = s\n');
  expect(await resolve({ AWS_SHARED_CREDENTIALS_FILE: other })).toMatchObject({ accessKeyId: 'ALT' });
});
it.each(['role_arn = arn:aws:iam::1:role/x\nsource_profile = default', 'credential_process = /bin/true', 'sso_session = s'])('refuses an unsupported profile (%s) instead of falling through', async (line) => {
  await writeFile(join(home, '.aws', 'config'), `[profile odd]\n${line}\n`);
  await expect(resolve({ AWS_PROFILE: 'odd', AWS_EC2_METADATA_DISABLED: 'true' })).rejects.toMatchObject({ kind: 'credentials' });
});
it('refuses web identity and an oversized file', async () => {
  await expect(resolve({ AWS_WEB_IDENTITY_TOKEN_FILE: '/x', AWS_ROLE_ARN: 'arn' })).rejects.toMatchObject({ kind: 'credentials' });
  await writeFile(join(home, '.aws', 'credentials'), `[default]\n${'#'.repeat(70_000)}\n`);
  await expect(resolve({})).rejects.toMatchObject({ kind: 'credentials' });
});
it('fetches container credentials with the authorization token', async () => {
  const origin = await serve({ 'GET /creds': () => [200, creds('ECS')] });
  const token = join(home, 'token'); await writeFile(token, 'secret-token\n');
  expect(await resolve({ AWS_CONTAINER_CREDENTIALS_FULL_URI: `${origin}/creds`, AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE: token })).toMatchObject({ accessKeyId: 'ECS', sessionToken: 't', expiresAt: Date.parse('2030-01-01T00:00:00Z') });
  expect(seen[0]!.headers.authorization).toBe('secret-token');
  await expect(resolve({ AWS_CONTAINER_CREDENTIALS_FULL_URI: 'http://example.com/creds' })).rejects.toMatchObject({ kind: 'credentials' });
});
it('uses IMDSv2: a session token, the role name, then its credentials', async () => {
  const origin = await serve({
    'PUT /latest/api/token': () => [200, 'SESSION'],
    'GET /latest/meta-data/iam/security-credentials/': (req) => [req.headers['x-aws-ec2-metadata-token'] === 'SESSION' ? 200 : 401, 'beetle-role\n'],
    'GET /latest/meta-data/iam/security-credentials/beetle-role': () => [200, creds('IMDS')],
  });
  expect(await resolve({ AWS_EC2_METADATA_SERVICE_ENDPOINT: origin })).toMatchObject({ accessKeyId: 'IMDS' });
  await expect(resolve({ AWS_EC2_METADATA_DISABLED: 'true' })).rejects.toMatchObject({ kind: 'credentials' });
});
it('caches until five minutes before expiry and re-resolves after invalidate', async () => {
  let issued = 0;
  const origin = await serve({ 'GET /creds': () => [200, creds(`K${++issued}`, new Date(10 * 60_000).toISOString())] });
  let now = 0; const chain = credentialChain({ env: { AWS_CONTAINER_CREDENTIALS_FULL_URI: `${origin}/creds` }, home }, io, () => now);
  expect((await chain.resolve(attempt)).accessKeyId).toBe('K1');
  now = 4 * 60_000; expect((await chain.resolve(attempt)).accessKeyId).toBe('K1');
  now = 5 * 60_000 + 1; expect((await chain.resolve(attempt)).accessKeyId).toBe('K2');
  chain.invalidate(); expect((await chain.resolve(attempt)).accessKeyId).toBe('K3');
});
it('parses the shared-file INI subset', () => {
  expect(parseIni('[a]\nx = 1\n; c\n[ b ]\nY=2\n')).toEqual(new Map([['a', { x: '1' }], ['b', { y: '2' }]]));
});
