/**
 * `compose.agent.yml` setup (decision 078): enrols this host as a remote agent, or after an image update
 * rewrites its configuration from the backend's current engine catalogue. Safe to run again.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, chown, mkdir, readFile, rename, stat, writeFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { UnixDockerTransport } from '../../../agent/src/backends/docker/index.js';
import { enterContainerIdentity } from '../../../agent/src/bootstrap/index.js';
import { readLinkState, writeLinkState } from '../../../agent/src/link/index.js';
import { ProvisionError } from '../types.js';
import { pullMissingImages } from '../src/image-pull.js';
import { keepEarlier, matchCatalogue } from './catalogue.js';
import type { Catalogue } from './catalogue.js';
import { hostPolicy, inspectHost, SetupRefusal } from './host.js';
import type { HostFacts } from './host.js';
import { journalAuthority } from './journal.js';
import { enrol, enrolledCatalogue, startJoin } from './link.js';

/** Ctrl+C and `compose down` stop a download; as PID 1 nothing would without a handler. */
const stopped = new AbortController();
const DOCKER_SOCKET = '/var/run/docker.sock';
type Environment = Readonly<Record<string, string | undefined>>;
const directories = ['', 'config', 'agent', 'agent/journal', 'agent/staging', 'agent/inputs'];
function required(environment: Environment, name: string): string {
  const value = environment[name];
  if (!value) throw new SetupRefusal(`Set ${name}.`);
  return value;
}
/**
 * The fresh volume belongs to root; hand its private layout to the runtime identity, once. Root has no
 * DAC override here, so every directory is made before any is handed over, children first: a data
 * directory that is no longer root's means the layout is complete.
 */
async function prepare(data: string): Promise<void> {
  if (process.getuid?.() !== 0) return;
  const paths = directories.map((name) => join(data, name));
  const owner = await stat(data).then(
    (found) => found.uid,
    () => 0,
  );
  if (owner === 0) {
    for (const path of paths) await mkdir(path, { mode: 0o700, recursive: true });
    for (const path of paths.reverse()) {
      await chmod(path, 0o700);
      await chown(path, 1000, 1000);
    }
  }
  enterContainerIdentity();
}
async function replace(path: string, content: string): Promise<void> {
  const next = `${path}.next`;
  await writeFile(next, content, { mode: 0o600 });
  await rename(next, path);
}
async function credential(path: string): Promise<void> {
  const present = await lstat(path).then(
    () => true,
    () => false,
  );
  if (!present) await replace(path, randomBytes(48).toString('base64url'));
}
/** The map this host was last set up with; none before the first setup. */
async function earlierImages(data: string): Promise<Record<string, string>> {
  const text = await readFile(join(data, 'config/agent.json'), 'utf8').catch(() => '{}');
  return (JSON.parse(text) as { localImages?: Record<string, string> }).localImages ?? {};
}
async function configure(
  data: string,
  environment: Environment,
  { catalogue, host, localImages }: { catalogue: Catalogue; host: HostFacts; localImages: Record<string, string> },
) {
  const config = join(data, 'config');
  const instance = required(environment, 'BEETLE_COMPOSE_INSTANCE');
  const agent = {
    version: 1,
    installation: {
      installationId: catalogue.installationId,
      stagingRoot: join(data, 'agent/staging'),
      expectedDaemonId: host.daemonId,
      agentContainer: `beetle-${instance}-agent`,
      agentImageId: host.agentImageId,
      user: catalogue.engines[0]!.profile.user,
      agentIdentity: 'socket-group-drop-v1',
    },
    dockerSocket: '/var/run/docker.sock',
    journalDirectory: join(data, 'agent/journal'),
    credentialFile: join(config, 'agent-token'),
    minimumFreeBytes: catalogue.minimumFreeBytes,
    configuration: hostPolicy(host),
    providers: { inputRoot: join(data, 'agent/inputs'), secretBindings: [] },
    engines: catalogue.engines,
    ...(Object.keys(localImages).length ? { localImages } : {}),
    // Only the link reaches the runner listener.
    listen: { host: '127.0.0.1', port: 4312 },
  };
  const text = JSON.stringify(agent);
  await credential(join(config, 'agent-token'));
  await replace(join(config, 'agent.json'), text);
  await replace(
    join(config, 'configuration-state.json'),
    JSON.stringify({
      version: 1,
      operationId: randomUUID(),
      installationId: catalogue.installationId,
      phase: 'ready',
      configDigests: { 'agent.json': createHash('sha256').update(text).digest('hex') },
    }),
  );
}
async function download(docker: UnixDockerTransport, images: readonly string[]): Promise<void> {
  await pullMissingImages(images, { docker, socketPath: DOCKER_SOCKET, signal: stopped.signal });
  if (stopped.signal.aborted) throw new ProvisionError('cancelled');
}
async function setup(environment: Environment): Promise<string> {
  const home = required(environment, 'BEETLE_COMPOSE_HOME');
  const instance = required(environment, 'BEETLE_COMPOSE_INSTANCE');
  const data = join(home, 'data');
  await prepare(data);
  const statePath = join(data, 'agent/journal/link.json');
  const state = await readLinkState(statePath);
  const address = environment.BEETLE_BACKEND || state?.backend;
  if (!address) throw new SetupRefusal('Set BEETLE_BACKEND to host:port or https://host/agent.');
  const known = state ? await enrolledCatalogue(state, address) : null;
  const token = environment.BEETLE_JOIN_TOKEN;
  if (!known && !token) throw new SetupRefusal('Set BEETLE_JOIN_TOKEN to a new join token from Settings, Agents.');
  const docker = new UnixDockerTransport(DOCKER_SOCKET);
  const agent = required(environment, 'BEETLE_COMPOSE_AGENT_IMAGE');
  const engines = [
    required(environment, 'BEETLE_COMPOSE_ENGINE_IMAGE'),
    required(environment, 'BEETLE_COMPOSE_EXPORT_IMAGE'),
  ];
  // Before joining: the backend holds an unproven connection for seconds, not for a download.
  await download(docker, [agent, ...engines]);
  const joining = known ? null : await startJoin(token!, address);
  const catalogue = known ?? joining!.catalogue;
  const host = await inspectHost(docker, { agent, engines }, `beetle-${instance}-targets`);
  const matched = matchCatalogue(catalogue, host, home, instance);
  const localImages = keepEarlier(matched, catalogue, await earlierImages(data));
  await configure(data, environment, { catalogue, host, localImages });
  const configPath = join(data, 'config/agent.json');
  const workerUrl = new URL('./agent-worker.js', import.meta.url);
  const authority = await journalAuthority(configPath, join(data, 'agent/journal/journal.sqlite'), workerUrl);
  if (joining) {
    await enrol(joining, authority, statePath);
    return 'This host is enrolled. Start the agent.';
  }
  await writeLinkState(statePath, { ...state!, backend: address });
  return 'The agent configuration is up to date.';
}

process.umask(0o077);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stopped.abort());
try {
  process.stdout.write(`${await setup(process.env)}\n`);
} catch (error) {
  const code = error instanceof ProvisionError ? `${error.code}: ` : '';
  const cancelled = error instanceof ProvisionError && error.code === 'cancelled';
  const reason = cancelled ? 'cancelled' : `${code}${(error as Error).message}`;
  process.stderr.write(`Agent setup failed: ${reason}\n`);
  process.exitCode = 1;
}
