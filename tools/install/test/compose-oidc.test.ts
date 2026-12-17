import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { composeOidcEnvironment } from '../compose/oidc.js';

const settings = {
  BEETLE_OIDC_ISSUER: 'https://identity.example.test/realms/lab',
  BEETLE_OIDC_CLIENT_ID: 'beetle-lab',
  BEETLE_OIDC_OWNER_EMAIL: 'owner@example.test',
};
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));

it('hands the upgrade candidate nothing when OIDC is not configured (decision 058)', async () => {
  expect(await composeOidcEnvironment({ BEETLE_S3_BUCKET: 'beetle-artefacts', BEETLE_OIDC_ISSUER: '' })).toEqual([]);
});

it('hands the upgrade candidate the settings with the secret inline, in memory', async () => {
  expect(await composeOidcEnvironment({ ...settings, BEETLE_OIDC_CLIENT_SECRET: 'synthetic-secret' })).toEqual([
    'BEETLE_OIDC_ISSUER=https://identity.example.test/realms/lab',
    'BEETLE_OIDC_CLIENT_ID=beetle-lab',
    'BEETLE_OIDC_OWNER_EMAIL=owner@example.test',
    'BEETLE_OIDC_CLIENT_SECRET=synthetic-secret',
  ]);
  const folder = mkdtempSync(join(tmpdir(), 'beetle-oidc-'));
  folders.push(folder);
  writeFileSync(join(folder, 'secret'), 'file-secret\n', { mode: 0o600 });
  const entries = await composeOidcEnvironment({ ...settings, BEETLE_OIDC_CLIENT_SECRET_FILE: join(folder, 'secret') });
  expect(entries.at(-1)).toBe('BEETLE_OIDC_CLIENT_SECRET=file-secret');
  expect(entries.some((entry) => entry.startsWith('BEETLE_OIDC_CLIENT_SECRET_FILE='))).toBe(false);
});

it('refuses an unreadable, linked or doubled secret without echoing it', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'beetle-oidc-'));
  folders.push(folder);
  writeFileSync(join(folder, 'secret'), 'file-secret', { mode: 0o600 });
  symlinkSync(join(folder, 'secret'), join(folder, 'link'));
  for (const secret of [
    { BEETLE_OIDC_CLIENT_SECRET_FILE: join(folder, 'missing') },
    { BEETLE_OIDC_CLIENT_SECRET_FILE: join(folder, 'link') },
    { BEETLE_OIDC_CLIENT_SECRET: 'PRIVATE', BEETLE_OIDC_CLIENT_SECRET_FILE: join(folder, 'secret') },
    {},
  ]) {
    const failure = await composeOidcEnvironment({ ...settings, ...secret }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'invalid_input' });
    expect(String(failure)).not.toContain('PRIVATE');
  }
  await expect(composeOidcEnvironment({ ...settings, BEETLE_OIDC_ISSUER: 'a\0b', BEETLE_OIDC_CLIENT_SECRET: 's' })).rejects.toMatchObject({ code: 'invalid_input' });
});
