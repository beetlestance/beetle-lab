import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { listenerIngress, loadBackendConfiguration } from './configuration.js';
import { settingsFixture } from '../../test/domain/fixtures.js';
import { pin, credential } from '../../test/bootstrap/agent-config/fixture.js';
const roots: string[] = [];
const execute = promisify(execFile);
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'beetle-configuration-')));
  roots.push(root);
  const data = join(root, 'data');
  await mkdir(data, { mode: 0o700 });
  const config = join(root, 'installation.json');
  const installation = settingsFixture().chain.installation;
  await writeFile(config, JSON.stringify(installation), { mode: 0o600 });
  const tokenFile = join(root, 'agent-token');
  await writeFile(tokenFile, credential, { mode: 0o600 });
  const agentConfig = join(root, 'agent.json');
  await writeFile(
    agentConfig,
    JSON.stringify({
      version: 1,
      origin: 'http://agent:4312',
      tokenFile,
      expectedInstallationId: installation.id,
      profiles: [pin()],
      storageAllocationBytes: 20000,
      freeSpaceReserveBytes: 2000,
    }),
    { mode: 0o600 },
  );
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  await writeFile(
    join(root, 'configuration-state.json'),
    JSON.stringify({
      version: 1,
      phase: 'ready',
      installationId: installation.id,
      configDigests: {
        'installation.json': hash(JSON.stringify(installation)),
        'backend-agent.json': hash(await readFile(agentConfig, 'utf8')),
      },
    }),
    { mode: 0o600 },
  );
  const environment = {
    BEETLE_AGENT_CONFIG_FILE: agentConfig,
    BEETLE_CONFIG_FILE: config,
    BEETLE_DATA_DIR: data,
    BEETLE_EXTERNAL_ORIGIN: 'http://localhost:4310',
  };
  return { root, config, agentConfig, tokenFile, data, installation, environment };
}
const worker = new URL('file:///synthetic/worker.js');
it('loads only explicit installation settings and preserves unknown runtime capacity', async () => {
  const value = await fixture();
  const loaded = await loadBackendConfiguration(value.environment, worker);
  expect(loaded.listen).toEqual({ host: '127.0.0.1', port: 4311 });
  expect(loaded.application.metadata).toEqual({
    path: join(await realpath(value.data), 'metadata.sqlite'),
    workerUrl: worker,
    installation: value.installation,
    runtime: null,
  });
  expect(loaded.application.externalOrigin).toBe('http://localhost:4310');
  expect(loaded.application.agent?.connection.configuration.profiles).toEqual([pin()]);
  expect(loaded.application.agent?.dataRoot).toBe(await realpath(value.data));
  expect(Object.isFrozen(loaded)).toBe(true);
});
it('treats only the reserved container listener as behind the bundled proxy (decision 035)', async () => {
  expect(listenerIngress('0.0.0.0')).toBe('loopback-proxy');
  expect(listenerIngress('127.0.0.1')).toBe('socket');
  expect(listenerIngress('::1')).toBe('socket');
  const value = await fixture();
  expect((await loadBackendConfiguration(value.environment, worker)).application.ingress).toBe('socket');
  const proxied = await loadBackendConfiguration({ ...value.environment, BEETLE_LISTEN_HOST: '0.0.0.0' }, worker);
  expect(proxied.application.ingress).toBe('loopback-proxy');
});
it.each(['0', '-1', '65536', '1.5', '04311', '4311junk'])('rejects invalid listener port %s', async (port) => {
  const value = await fixture();
  await expect(
    loadBackendConfiguration({ ...value.environment, BEETLE_LISTEN_PORT: port }, worker),
  ).rejects.toMatchObject({ code: 'listener' });
});
it('requires absolute installation paths and explicit origin instead of ambient machine guesses', async () => {
  const value = await fixture();
  for (const environment of [
    { ...value.environment, BEETLE_CONFIG_FILE: 'relative.json' },
    { ...value.environment, BEETLE_DATA_DIR: '../data' },
    { ...value.environment, BEETLE_EXTERNAL_ORIGIN: '' },
    { ...value.environment, BEETLE_LISTEN_HOST: 'some-network-host' },
  ]) {
    await expect(loadBackendConfiguration(environment, worker)).rejects.toThrow('Backend startup failed');
  }
});
const oidcEnvironment = {
  BEETLE_OIDC_ISSUER: 'https://identity.example.test/realms/lab',
  BEETLE_OIDC_CLIENT_ID: 'beetle-lab',
  BEETLE_OIDC_CLIENT_SECRET: 'synthetic-secret',
  BEETLE_OIDC_OWNER_EMAIL: 'owner@example.test',
};
it('requires explicit network access for an origin on another host and HTTPS for it (decision 032)', async () => {
  const value = await fixture();
  expect((await loadBackendConfiguration(value.environment, worker)).application.access).toBe('local');
  const remote = { ...value.environment, BEETLE_EXTERNAL_ORIGIN: 'https://beetle.test:8443' };
  await expect(loadBackendConfiguration(remote, worker)).rejects.toMatchObject({ code: 'configuration' });
  // Decision 058: network access also requires OIDC.
  await expect(loadBackendConfiguration({ ...remote, BEETLE_ACCESS: 'network' }, worker)).rejects.toMatchObject({
    code: 'configuration',
  });
  const loaded = await loadBackendConfiguration({ ...remote, ...oidcEnvironment, BEETLE_ACCESS: 'network' }, worker);
  expect(loaded.application).toMatchObject({ externalOrigin: 'https://beetle.test:8443', access: 'network' });
  expect(loaded.application.oidc?.issuer.href).toBe(oidcEnvironment.BEETLE_OIDC_ISSUER);
  for (const environment of [
    { ...remote, ...oidcEnvironment, BEETLE_ACCESS: 'network', BEETLE_EXTERNAL_ORIGIN: 'http://beetle.test:8443' },
    { ...remote, BEETLE_ACCESS: 'public' },
    { ...value.environment, BEETLE_ACCESS: 'Network' },
  ]) {
    await expect(loadBackendConfiguration(environment, worker)).rejects.toMatchObject({ code: 'configuration' });
  }
});
it('rejects unsafe file types, permissions, oversize and invalid UTF8 without raw diagnostics', async () => {
  const value = await fixture();
  const target = join(value.root, 'link.json');
  await symlink(value.config, target);
  await expect(
    loadBackendConfiguration({ ...value.environment, BEETLE_CONFIG_FILE: target }, worker),
  ).rejects.toMatchObject({ code: 'configuration' });
  for (const bytes of [Buffer.alloc(32_769, 32), Buffer.from([0xff]), Buffer.from('PRIVATE_SENTINEL')]) {
    await writeFile(value.config, bytes);
    const error: unknown = await loadBackendConfiguration(value.environment, worker).catch(
      (failure: unknown) => failure,
    );
    expect(error).toMatchObject({ code: 'configuration' });
    expect(String(error)).not.toContain('PRIVATE_SENTINEL');
  }
  await writeFile(value.config, JSON.stringify(value.installation));
  await chmod(value.config, 0o666);
  await expect(loadBackendConfiguration(value.environment, worker)).rejects.toMatchObject({ code: 'configuration' });
});
it('requires an installation-owned private data directory', async () => {
  const value = await fixture();
  await chmod(value.data, 0o755);
  await expect(loadBackendConfiguration(value.environment, worker)).rejects.toMatchObject({ code: 'data_directory' });
});
it('rejects a FIFO without waiting for a writer, under an independent process deadline', async () => {
  const value = await fixture();
  const fifo = join(value.root, 'configuration-fifo');
  await execute('mkfifo', [fifo], { timeout: 2000 });
  const source = new URL('./configuration.ts', import.meta.url).href;
  const code = `import {loadBackendConfiguration} from ${JSON.stringify(source)};
    try { await loadBackendConfiguration(JSON.parse(process.argv[1]),new URL('file:///synthetic/worker.js')); process.exitCode=2; }
    catch(error) { process.stdout.write(error.code==='configuration'?'rejected':'wrong'); }`;
  const result = await execute(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      code,
      JSON.stringify({ ...value.environment, BEETLE_CONFIG_FILE: fifo }),
    ],
    { timeout: 5000, maxBuffer: 1024 },
  );
  expect(result.stdout).toBe('rejected');
});
it('rejects unknown installation fields and malformed settings before opening storage', async () => {
  const value = await fixture();
  for (const input of [
    { ...value.installation, secret: 'PRIVATE_SENTINEL' },
    { ...value.installation, version: 2 },
    { ...value.installation, values: {} },
    { ...value.installation, id: 'bad' },
  ]) {
    await writeFile(value.config, JSON.stringify(input));
    await expect(loadBackendConfiguration(value.environment, worker)).rejects.toMatchObject({ code: 'configuration' });
  }
});

it('requires explicit private agent configuration and redacts invalid agent file failures', async () => {
  const value = await fixture();
  await expect(
    loadBackendConfiguration(
      {
        BEETLE_CONFIG_FILE: value.config,
        BEETLE_DATA_DIR: value.data,
        BEETLE_EXTERNAL_ORIGIN: value.environment.BEETLE_EXTERNAL_ORIGIN,
      },
      worker,
    ),
  ).rejects.toMatchObject({ code: 'configuration' });
  for (const file of ['', 'relative.json']) {
    await expect(
      loadBackendConfiguration({ ...value.environment, BEETLE_AGENT_CONFIG_FILE: file }, worker),
    ).rejects.toMatchObject({ code: 'configuration' });
  }
  await writeFile(value.agentConfig, 'SYNTHETIC_PRIVATE_MARKER');
  const error = await loadBackendConfiguration(value.environment, worker).catch((failure: unknown) => failure);
  expect(error).toMatchObject({ code: 'configuration' });
  expect(String(error)).not.toContain('SYNTHETIC_PRIVATE_MARKER');
});

// Decision 044: the environment says where a store is; the selector records what it was bound to.
const s3 = {
  BEETLE_S3_BUCKET: 'beetle-artefacts',
  BEETLE_S3_ENDPOINT: 'https://minio.example.internal:9000',
  BEETLE_S3_PREFIX: 'lab',
};
async function bindArtefacts(value: Awaited<ReturnType<typeof fixture>>, version = 2) {
  const path = join(value.root, 'configuration-state.json');
  const selector = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  const artefacts = {
    kind: 's3',
    bucket: s3.BEETLE_S3_BUCKET,
    endpoint: s3.BEETLE_S3_ENDPOINT,
    region: null,
    prefix: s3.BEETLE_S3_PREFIX,
    forcePathStyle: null,
    installationId: value.installation.id,
  };
  await writeFile(path, JSON.stringify({ ...selector, version, stores: { artefacts } }));
}
it('keeps a local installation local and refuses S3 settings it was never moved to', async () => {
  const value = await fixture();
  await expect(
    loadBackendConfiguration({ ...value.environment, BEETLE_S3_BUCKET: '' }, worker),
  ).resolves.not.toHaveProperty('application.artefactStore');
  const refusal = await loadBackendConfiguration({ ...value.environment, ...s3 }, worker).catch(
    (error: unknown) => error,
  );
  expect(refusal).toMatchObject({ code: 'binding_changed', cause: { reason: 'not_moved' } });
  await expect(
    loadBackendConfiguration({ ...value.environment, BEETLE_S3_REGION: 'eu-west-1' }, worker),
  ).rejects.toMatchObject({ code: 'configuration' });
});
it('refuses a recorded binding whose settings were dropped or changed, and selects a matching one', async () => {
  const value = await fixture();
  await bindArtefacts(value);
  const { BEETLE_S3_PREFIX: _dropped, ...withoutPrefix } = s3;
  void _dropped;
  for (const environment of [
    value.environment,
    { ...value.environment, ...withoutPrefix },
    { ...value.environment, ...s3, BEETLE_S3_ENDPOINT: '' },
    { ...value.environment, ...s3, BEETLE_S3_REGION: 'eu-west-1' },
  ]) {
    await expect(loadBackendConfiguration(environment, worker)).rejects.toMatchObject({
      code: 'binding_changed',
      cause: { reason: 'changed' },
    });
  }
  // A matching binding selects the external store; its marker is checked when the store opens.
  const selected = await loadBackendConfiguration({ ...value.environment, ...s3 }, worker);
  expect(selected.application.artefactStore).toEqual({
    kind: 's3',
    bucket: s3.BEETLE_S3_BUCKET,
    endpoint: s3.BEETLE_S3_ENDPOINT,
    region: null,
    prefix: s3.BEETLE_S3_PREFIX,
    forcePathStyle: null,
    installationId: value.installation.id,
  });
});
it('refuses a binding in a version 1 selector and does not compare the environment offline', async () => {
  const value = await fixture();
  await bindArtefacts(value, 1);
  await expect(loadBackendConfiguration({ ...value.environment, ...s3 }, worker)).rejects.toMatchObject({
    code: 'configuration',
  });
  await bindArtefacts(value);
  const receipt = JSON.parse(await readFile(join(value.root, 'configuration-state.json'), 'utf8')) as unknown;
  const offline = await loadBackendConfiguration(value.environment, worker, { baseline: true, receipt });
  expect(offline.application.artefactStore).toMatchObject({ kind: 's3', bucket: s3.BEETLE_S3_BUCKET });
});
// Decision 049: an artefact store move that has not switched the binding refuses every start.
it('refuses to start while an artefact store move is copying, and starts once it switched', async () => {
  const value = await fixture();
  const fact = { version: 1, operationId: '00000000-0000-4000-8000-0000000000aa', to: 's3' };
  const path = join(value.data, 'artefact-move.json');
  await writeFile(path, JSON.stringify({ ...fact, state: 'copying', movedAt: null }), { mode: 0o600 });
  const refusal = await loadBackendConfiguration(value.environment, worker).catch((error: unknown) => error);
  expect(refusal).toMatchObject({ code: 'store_move_required' });
  const { startupFailureMessage } = await import('./failure.js');
  expect(startupFailureMessage(refusal)).toContain('same --to and --operation-id');
  await writeFile(path, JSON.stringify({ ...fact, state: 'switched', movedAt: '2026-12-13T10:00:00.000Z' }));
  await expect(loadBackendConfiguration(value.environment, worker)).resolves.toHaveProperty('application');
  await writeFile(path, JSON.stringify({ ...fact, state: 'copying', movedAt: '2026-12-13T10:00:00.000Z' }));
  await expect(loadBackendConfiguration(value.environment, worker)).rejects.toMatchObject({ code: 'configuration' });
});
