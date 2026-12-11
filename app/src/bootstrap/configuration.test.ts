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
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'beetle-configuration-'))); roots.push(root);
  const data = join(root, 'data'); await mkdir(data, { mode: 0o700 });
  const config = join(root, 'installation.json'); const installation = settingsFixture().chain.installation;
  await writeFile(config, JSON.stringify(installation), { mode: 0o600 });
  const tokenFile = join(root, 'agent-token'); await writeFile(tokenFile, credential, { mode: 0o600 });
  const agentConfig = join(root, 'agent.json');
  await writeFile(agentConfig, JSON.stringify({ version: 1, origin: 'http://agent:4312', tokenFile,
    expectedInstallationId: installation.id, profiles: [pin()], storageAllocationBytes: 20000, freeSpaceReserveBytes: 2000 }), { mode: 0o600 });
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  await writeFile(join(root, 'configuration-state.json'), JSON.stringify({version: 1, phase: 'ready',
    installationId: installation.id, configDigests: {'installation.json': hash(JSON.stringify(installation)),
      'backend-agent.json': hash(await readFile(agentConfig, 'utf8'))}}), {mode: 0o600});
  const environment = { BEETLE_AGENT_CONFIG_FILE: agentConfig, BEETLE_CONFIG_FILE: config, BEETLE_DATA_DIR: data, BEETLE_EXTERNAL_ORIGIN: 'http://localhost:4310' };
  return { root, config, agentConfig, tokenFile, data, installation, environment };
}
const worker = new URL('file:///synthetic/worker.js');
it('loads only explicit installation settings and preserves unknown runtime capacity', async () => {
  const value = await fixture();
  const loaded = await loadBackendConfiguration(value.environment, worker);
  expect(loaded.listen).toEqual({ host: '127.0.0.1', port: 4311 });
  expect(loaded.application.metadata).toEqual({ path: join(await realpath(value.data), 'metadata.sqlite'), workerUrl: worker,
    installation: value.installation, runtime: null });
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
it.each(['0', '-1', '65536', '1.5', '04311', '4311junk'])('rejects invalid listener port %s', async port => {
  const value = await fixture();
  await expect(loadBackendConfiguration({ ...value.environment, BEETLE_LISTEN_PORT: port }, worker)).rejects.toMatchObject({ code: 'listener' });
});
it('requires absolute installation paths and explicit origin instead of ambient machine guesses', async () => {
  const value = await fixture();
  for (const environment of [{ ...value.environment, BEETLE_CONFIG_FILE: 'relative.json' },
    { ...value.environment, BEETLE_DATA_DIR: '../data' }, { ...value.environment, BEETLE_EXTERNAL_ORIGIN: '' },
    { ...value.environment, BEETLE_LISTEN_HOST: 'some-network-host' }]) {
    await expect(loadBackendConfiguration(environment, worker)).rejects.toThrow('Backend startup failed');
  }
});
it('requires explicit network access for an origin on another host and HTTPS for it (decision 032)', async () => {
  const value = await fixture();
  expect((await loadBackendConfiguration(value.environment, worker)).application.access).toBe('local');
  const remote = { ...value.environment, BEETLE_EXTERNAL_ORIGIN: 'https://beetle.test:8443' };
  await expect(loadBackendConfiguration(remote, worker)).rejects.toMatchObject({ code: 'configuration' });
  const loaded = await loadBackendConfiguration({ ...remote, BEETLE_ACCESS: 'network' }, worker);
  expect(loaded.application).toMatchObject({ externalOrigin: 'https://beetle.test:8443', access: 'network' });
  for (const environment of [{ ...remote, BEETLE_ACCESS: 'network', BEETLE_EXTERNAL_ORIGIN: 'http://beetle.test:8443' },
    { ...remote, BEETLE_ACCESS: 'public' }, { ...value.environment, BEETLE_ACCESS: 'Network' }]) {
    await expect(loadBackendConfiguration(environment, worker)).rejects.toMatchObject({ code: 'configuration' });
  }
});
it('rejects unsafe file types, permissions, oversize and invalid UTF8 without raw diagnostics', async () => {
  const value = await fixture(); const target = join(value.root, 'link.json'); await symlink(value.config, target);
  await expect(loadBackendConfiguration({ ...value.environment, BEETLE_CONFIG_FILE: target }, worker)).rejects.toMatchObject({ code: 'configuration' });
  for (const bytes of [Buffer.alloc(32_769, 32), Buffer.from([0xff]), Buffer.from('PRIVATE_SENTINEL')]) {
    await writeFile(value.config, bytes);
    const error: unknown = await loadBackendConfiguration(value.environment, worker).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'configuration' }); expect(String(error)).not.toContain('PRIVATE_SENTINEL');
  }
  await writeFile(value.config, JSON.stringify(value.installation)); await chmod(value.config, 0o666);
  await expect(loadBackendConfiguration(value.environment, worker)).rejects.toMatchObject({ code: 'configuration' });
});
it('requires an installation-owned private data directory', async () => {
  const value = await fixture(); await chmod(value.data, 0o755);
  await expect(loadBackendConfiguration(value.environment, worker)).rejects.toMatchObject({ code: 'data_directory' });
});
it('rejects a FIFO without waiting for a writer, under an independent process deadline', async () => {
  const value = await fixture(); const fifo = join(value.root, 'configuration-fifo');
  await execute('mkfifo', [fifo], { timeout: 2000 });
  const source = new URL('./configuration.ts', import.meta.url).href;
  const code = `import {loadBackendConfiguration} from ${JSON.stringify(source)};
    try { await loadBackendConfiguration(JSON.parse(process.argv[1]),new URL('file:///synthetic/worker.js')); process.exitCode=2; }
    catch(error) { process.stdout.write(error.code==='configuration'?'rejected':'wrong'); }`;
  const result = await execute(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code,
    JSON.stringify({ ...value.environment, BEETLE_CONFIG_FILE: fifo })], { timeout: 5000, maxBuffer: 1024 });
  expect(result.stdout).toBe('rejected');
});
it('rejects unknown installation fields and malformed settings before opening storage', async () => {
  const value = await fixture();
  for (const input of [{ ...value.installation, secret: 'PRIVATE_SENTINEL' }, { ...value.installation, version: 2 },
    { ...value.installation, values: {} }, { ...value.installation, id: 'bad' }]) {
    await writeFile(value.config, JSON.stringify(input));
    await expect(loadBackendConfiguration(value.environment, worker)).rejects.toMatchObject({ code: 'configuration' });
  }
});

it('requires explicit private agent configuration and redacts invalid agent file failures', async () => {
  const value = await fixture();
  await expect(loadBackendConfiguration({ BEETLE_CONFIG_FILE: value.config, BEETLE_DATA_DIR: value.data,
    BEETLE_EXTERNAL_ORIGIN: value.environment.BEETLE_EXTERNAL_ORIGIN }, worker)).rejects.toMatchObject({ code: 'configuration' });
  for (const file of ['', 'relative.json']) {
    await expect(loadBackendConfiguration({ ...value.environment, BEETLE_AGENT_CONFIG_FILE: file }, worker))
      .rejects.toMatchObject({ code: 'configuration' });
  }
  await writeFile(value.agentConfig, 'SYNTHETIC_PRIVATE_MARKER');
  const error = await loadBackendConfiguration(value.environment, worker).catch((failure: unknown) => failure);
  expect(error).toMatchObject({ code: 'configuration' }); expect(String(error)).not.toContain('SYNTHETIC_PRIVATE_MARKER');
});
