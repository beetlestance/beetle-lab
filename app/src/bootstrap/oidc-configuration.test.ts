import { afterEach, expect, it } from 'vitest';
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { oidcConfigurationHints, OidcConfigurationError, readOidcSettings } from './oidc-configuration.js';
import { startupFailureMessage } from './failure.js';
import { BootstrapError } from './configuration.js';

const origin = 'https://lab.example.test';
const env = {
  BEETLE_OIDC_ISSUER: 'https://identity.example.test/realms/lab',
  BEETLE_OIDC_CLIENT_ID: 'beetle-lab',
  BEETLE_OIDC_CLIENT_SECRET: 'synthetic-secret',
  BEETLE_OIDC_OWNER_EMAIL: 'owner@example.test',
};
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const refused = (promise: Promise<unknown>, reason: string) => expect(promise).rejects.toMatchObject({ reason });

it('reads the network settings and keeps the backchannel unset by default', async () => {
  const settings = await readOidcSettings(env, 'network', origin);
  expect(settings).toMatchObject({ clientId: 'beetle-lab', clientSecret: 'synthetic-secret', ownerEmail: 'owner@example.test' });
  expect(settings?.issuer.href).toBe(env.BEETLE_OIDC_ISSUER);
  expect(settings?.backchannelOrigin).toBeUndefined();
  expect((await readOidcSettings({ ...env, BEETLE_OIDC_BACKCHANNEL_ORIGIN: '' }, 'network', origin))?.backchannelOrigin).toBeUndefined();
});

it.each(['http://identity:8080', 'https://identity.example.test:8443/', 'http://[::1]:8080'])(
  'accepts the backchannel origin %s',
  async (value) => {
    const settings = await readOidcSettings({ ...env, BEETLE_OIDC_BACKCHANNEL_ORIGIN: value }, 'network', origin);
    expect(settings?.backchannelOrigin?.origin).toBe(new URL(value).origin);
  },
);

it.each(['http://identity/path', 'https://identity?', 'https://identity#', 'http://user@identity', 'ftp://identity'])(
  'refuses the backchannel origin %s',
  (value) => refused(readOidcSettings({ ...env, BEETLE_OIDC_BACKCHANNEL_ORIGIN: value }, 'network', origin), 'backchannel'),
);

it('requires OIDC for network access and refuses it on a loopback installation', async () => {
  await refused(readOidcSettings({}, 'network', origin), 'required');
  await refused(readOidcSettings({ BEETLE_OIDC_ISSUER: env.BEETLE_OIDC_ISSUER }, 'local', 'http://127.0.0.1:4567'), 'not_network');
  await expect(readOidcSettings({ BEETLE_OIDC_ISSUER: '' }, 'local', 'http://127.0.0.1:4567')).resolves.toBeUndefined();
  await refused(readOidcSettings(env, 'network', 'http://127.0.0.1:4567'), 'origin');
});

it.each([
  [{ BEETLE_OIDC_ISSUER: 'http://identity.example.test' }, 'issuer'],
  [{ BEETLE_OIDC_ISSUER: 'https://user:pw@identity.example.test' }, 'issuer'],
  [{ BEETLE_OIDC_ISSUER: 'https://identity.example.test/?x=1' }, 'issuer'],
  [{ BEETLE_OIDC_ISSUER: undefined }, 'issuer'],
  [{ BEETLE_OIDC_CLIENT_ID: 'client id\n' }, 'client_id'],
  [{ BEETLE_OIDC_CLIENT_ID: undefined }, 'client_id'],
  [{ BEETLE_OIDC_CLIENT_SECRET: undefined }, 'client_secret'],
  [{ BEETLE_OIDC_CLIENT_SECRET_FILE: '/run/secrets/x' }, 'client_secret'],
  [{ BEETLE_OIDC_OWNER_EMAIL: 'owner' }, 'owner_email'],
] as const)('refuses %o as %s', (change, reason) => refused(readOidcSettings({ ...env, ...change }, 'network', origin), reason));

it('reads the client secret from a regular file without following a link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'beetle-oidc-secret-'));
  roots.push(root);
  const file = join(root, 'secret');
  await writeFile(file, 'file-secret\n');
  await chmod(file, 0o400);
  const rest = { ...env, BEETLE_OIDC_CLIENT_SECRET: undefined };
  const settings = await readOidcSettings({ ...rest, BEETLE_OIDC_CLIENT_SECRET_FILE: file }, 'network', origin);
  expect(settings?.clientSecret).toBe('file-secret');
  await symlink(file, join(root, 'link'));
  await refused(readOidcSettings({ ...rest, BEETLE_OIDC_CLIENT_SECRET_FILE: join(root, 'link') }, 'network', origin), 'client_secret');
  await refused(readOidcSettings({ ...rest, BEETLE_OIDC_CLIENT_SECRET_FILE: 'relative' }, 'network', origin), 'client_secret');
});

it('prints one fixed hint naming the setting, never its value', () => {
  const error = new BootstrapError('configuration', { cause: new OidcConfigurationError('client_secret') });
  const message = startupFailureMessage(error);
  expect(message).toBe(`Beetle Lab backend startup failed: configuration. ${oidcConfigurationHints.client_secret}`);
  expect(message).not.toContain('synthetic-secret');
});
