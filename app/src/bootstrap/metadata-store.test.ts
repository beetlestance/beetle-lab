import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadBackendConfiguration } from './configuration.js';
import { startupFailureMessage } from './failure.js';
import { compareMetadataBinding, metadataStoreBinding, metadataStoreSettings } from './metadata-binding.js';
import { postgresLocation, selectMetadataStore } from './metadata-store.js';
import { captureStoreBinding } from './store-binding.js';
import { ownerLockKey } from '../adapters/outbound/postgres/owner-lock.js';
import { settingsFixture } from '../../test/domain/fixtures.js';
import { pin, credential } from '../../test/bootstrap/agent-config/fixture.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const installationId = settingsFixture().chain.installation.id;
const url = 'postgres://beetle@db.example.internal:6543/lab';

describe('BEETLE_DATABASE_* settings', () => {
  it('parses the URL with verify-full by default and never keeps a secret', () => {
    expect(metadataStoreSettings({ BEETLE_DATABASE_URL: url })).toEqual({
      kind: 'postgres', host: 'db.example.internal', port: 6543, database: 'lab', user: 'beetle', sslMode: 'verify-full',
      urlPassword: false, passwordFile: null, caFile: null,
    });
    const settings = metadataStoreSettings({ BEETLE_DATABASE_URL: 'postgresql://u:s3cret@10.0.0.5/db?sslmode=require' })!;
    expect(settings).toMatchObject({ port: 5432, sslMode: 'require', urlPassword: true });
    expect(JSON.stringify(settings)).not.toContain('s3cret');
    expect(metadataStoreSettings({ BEETLE_DATABASE_URL: '' })).toBeNull();
    expect(metadataStoreSettings({})).toBeNull();
  });

  it.each([
    [{ BEETLE_DATABASE_URL: 'mysql://u@h/db' }],
    [{ BEETLE_DATABASE_URL: `${url}?sslmode=prefer` }],
    [{ BEETLE_DATABASE_URL: `${url}?application_name=x` }],
    [{ BEETLE_DATABASE_URL: 'postgres://h/db' }],
    [{ BEETLE_DATABASE_URL: 'postgres://u@h/' }],
    [{ BEETLE_DATABASE_URL: url, BEETLE_DATABASE_PASSWORD_FILE: 'relative/file' }],
    [{ BEETLE_DATABASE_URL: 'postgres://u:p@h/db', BEETLE_DATABASE_PASSWORD_FILE: '/run/secrets/pg' }],
    [{ BEETLE_DATABASE_URL: url, BEETLE_DATABASE_HOST: 'h' }],
    [{ BEETLE_DATABASE_PASSWORD_FILE: '/run/secrets/pg' }],
  ])('refuses %o with configuration', (environment) => {
    expect(() => metadataStoreSettings(environment)).toThrow(expect.objectContaining({ code: 'configuration' }));
  });

  it('compares the environment with the recorded binding: SQLite, Postgres, or binding_changed', () => {
    const settings = metadataStoreSettings({ BEETLE_DATABASE_URL: url })!;
    const binding = metadataStoreBinding(settings, installationId);
    expect(binding).toEqual({ kind: 'postgres', host: 'db.example.internal', port: 6543, database: 'lab', installationId });
    expect(compareMetadataBinding(null, undefined)).toBeUndefined();
    expect(compareMetadataBinding(settings, binding)).toBe(binding);
    expect(() => compareMetadataBinding(settings, undefined)).toThrow(expect.objectContaining({ reason: 'not_moved', code: 'binding_changed' }));
    expect(() => compareMetadataBinding(null, binding)).toThrow(expect.objectContaining({ reason: 'changed' }));
    const other = metadataStoreSettings({ BEETLE_DATABASE_URL: url.replace('/lab', '/other') });
    expect(() => compareMetadataBinding(other, binding)).toThrow(expect.objectContaining({ reason: 'changed' }));
    // The user and TLS mode are not part of the binding: rotating them is not a move.
    const rotated = metadataStoreSettings({ BEETLE_DATABASE_URL: url.replace('beetle@', 'rotated@') + '?sslmode=verify-ca' });
    expect(compareMetadataBinding(rotated, binding)).toBe(binding);
  });

  it('records stores.metadata beside or without the artefact binding, for this installation only', () => {
    const metadata = { kind: 'postgres', host: 'db', port: 5432, database: 'lab', installationId };
    expect(captureStoreBinding({ metadata }, installationId)).toEqual({ metadata });
    expect(() => captureStoreBinding({ metadata: { ...metadata, installationId: 'other' } }, installationId)).toThrow();
    expect(() => captureStoreBinding({ metadata: { ...metadata, password: 'x' } }, installationId)).toThrow();
    expect(() => captureStoreBinding({}, installationId)).toThrow();
    expect(() => captureStoreBinding({ metadata, other: {} }, installationId)).toThrow();
  });
});

async function privateRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'beetle-metadata-store-')));
  roots.push(root);
  return root;
}

describe('the bound store connection settings', () => {
  it('reads the password and CA files privately and keys the lock on the installation', async () => {
    const root = await privateRoot();
    await writeFile(join(root, 'password'), 'synthetic-secret\n', { mode: 0o600 });
    await writeFile(join(root, 'ca.pem'), '-----BEGIN CERTIFICATE-----\nsynthetic\n', { mode: 0o600 });
    const environment = { BEETLE_DATABASE_URL: url, BEETLE_DATABASE_PASSWORD_FILE: join(root, 'password'), BEETLE_DATABASE_CA_FILE: join(root, 'ca.pem') };
    const selected = selectMetadataStore(environment, { kind: 'postgres', host: 'db.example.internal', port: 6543, database: 'lab', installationId })!;
    const location = await postgresLocation(environment, selected, new URL('file:///synthetic/postgres-helper.js'));
    expect(location).toEqual({
      helperUrl: 'file:///synthetic/postgres-helper.js',
      installationId,
      settings: {
        host: 'db.example.internal', port: 6543, database: 'lab', user: 'beetle', password: 'synthetic-secret', sslMode: 'verify-full',
        ca: '-----BEGIN CERTIFICATE-----\nsynthetic\n', applicationName: 'beetle-lab-backend', statementTimeoutMs: 4000,
        connectTimeoutMs: 4000, lockKey: ownerLockKey(installationId),
      },
    });
  });

  it('refuses a password file others can read, and a missing one, with configuration', async () => {
    const root = await privateRoot();
    await writeFile(join(root, 'password'), 'synthetic-secret', { mode: 0o640 });
    const binding = { kind: 'postgres' as const, host: 'db.example.internal', port: 6543, database: 'lab', installationId };
    for (const file of [join(root, 'password'), join(root, 'missing')]) {
      const environment = { BEETLE_DATABASE_URL: url, BEETLE_DATABASE_PASSWORD_FILE: file };
      await expect(postgresLocation(environment, selectMetadataStore(environment, binding)!, new URL('file:///h.js')))
        .rejects.toMatchObject({ code: 'configuration' });
    }
  });
});

async function installation() {
  const root = await privateRoot();
  const data = join(root, 'data');
  await mkdir(data, { mode: 0o700 });
  const record = settingsFixture().chain.installation;
  const config = join(root, 'installation.json');
  await writeFile(config, JSON.stringify(record), { mode: 0o600 });
  const tokenFile = join(root, 'agent-token');
  await writeFile(tokenFile, credential, { mode: 0o600 });
  const agentConfig = join(root, 'agent.json');
  await writeFile(agentConfig, JSON.stringify({ version: 1, origin: 'http://agent:4312', tokenFile, expectedInstallationId: record.id,
    profiles: [pin()], storageAllocationBytes: 20000, freeSpaceReserveBytes: 2000 }), { mode: 0o600 });
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const selector = { version: 2, phase: 'ready', installationId: record.id, configDigests: {
    'installation.json': hash(JSON.stringify(record)), 'backend-agent.json': hash(await readFile(agentConfig, 'utf8')) } };
  const environment = { BEETLE_AGENT_CONFIG_FILE: agentConfig, BEETLE_CONFIG_FILE: config, BEETLE_DATA_DIR: data,
    BEETLE_EXTERNAL_ORIGIN: 'http://localhost:4310' };
  const bind = (stores: unknown) => writeFile(join(root, 'configuration-state.json'), JSON.stringify({ ...selector, stores }), { mode: 0o600 });
  await writeFile(join(root, 'configuration-state.json'), JSON.stringify(selector), { mode: 0o600 });
  return { root, record, environment, bind };
}
const worker = new URL('file:///synthetic/worker.js');

describe('the composition root chooses the metadata worker from the binding', () => {
  it('refuses BEETLE_DATABASE_URL on a SQLite installation until the metadata is moved', async () => {
    const value = await installation();
    const loaded = await loadBackendConfiguration(value.environment, worker);
    expect(loaded.application.metadata).not.toHaveProperty('postgres');
    const refusal = await loadBackendConfiguration({ ...value.environment, BEETLE_DATABASE_URL: url }, worker).catch((error: unknown) => error);
    expect(refusal).toMatchObject({ code: 'binding_changed' });
    expect(startupFailureMessage(refusal)).toContain('setup store move metadata --to external');
  });

  it('selects the Postgres worker for a matching binding and refuses a dropped URL', async () => {
    const value = await installation();
    await writeFile(join(value.root, 'password'), 'synthetic-secret', { mode: 0o600 });
    await value.bind({ metadata: { kind: 'postgres', host: 'db.example.internal', port: 6543, database: 'lab', installationId: value.record.id } });
    const environment = { ...value.environment, BEETLE_DATABASE_URL: url, BEETLE_DATABASE_PASSWORD_FILE: join(value.root, 'password') };
    const loaded = await loadBackendConfiguration(environment, worker);
    expect(loaded.application.metadata.postgres).toMatchObject({
      helperUrl: 'file:///synthetic/postgres-helper.js',
      settings: { host: 'db.example.internal', database: 'lab', password: 'synthetic-secret', lockKey: ownerLockKey(value.record.id) },
    });
    const dropped = await loadBackendConfiguration(value.environment, worker).catch((error: unknown) => error);
    expect(dropped).toMatchObject({ code: 'binding_changed' });
    expect(startupFailureMessage(dropped)).toContain('setup store move metadata --to local');
  });
});
